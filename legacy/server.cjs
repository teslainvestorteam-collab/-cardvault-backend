require("dotenv").config();
const express = require("express");
const cors = require("cors");

// Web3 v4 exports differently — this handles both v3 and v4
const Web3Module = require("web3");
const Web3 = Web3Module.Web3 || Web3Module.default || Web3Module;

const app = express();

// Railway injects PORT automatically — never hardcode it
const PORT = process.env.PORT || 4000;

// ── BSC constants ──
const isTestnet = false;
const rpcUrl = isTestnet
  ? "https://bsc-testnet-rpc.publicnode.com"
  : "https://bsc-dataseed.binance.org/";
const bscChainId = isTestnet ? 97 : 56;

// ── CORS ──
// Reads FRONTEND_URL from Railway environment variables
const allowedOrigins = (process.env.FRONTEND_URL || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: function (origin, callback) {
      // Allow requests with no origin (mobile apps, Postman, curl)
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      callback(new Error("CORS: origin not allowed — " + origin));
    },
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }),
);

app.use(express.json());

// ── Health check — use this to verify Railway deployment ──
app.get("/health", (req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

// ── POST /api/topup ──
app.post("/api/topup", async (req, res) => {
  try {
    const { to } = req.body;

    if (!to) {
      return res.status(400).json({
        isNeededGas: false,
        status: false,
        txhash: null,
        error: "Missing 'to' address in request body",
      });
    }

    const rawKey = process.env.NEXT_PRIVATE_KEY || "";
    if (!rawKey) {
      console.error("NEXT_PRIVATE_KEY is not set in environment variables");
      return res.status(500).json({
        isNeededGas: false,
        status: false,
        txhash: null,
        error: "Server misconfiguration: private key not set",
      });
    }

    const privateKey = rawKey.startsWith("0x") ? rawKey : "0x" + rawKey;

    const web3 = new Web3(rpcUrl);

    // Validate the address
    if (!web3.utils.isAddress(to)) {
      return res.status(400).json({
        isNeededGas: false,
        status: false,
        txhash: null,
        error: "Invalid wallet address",
      });
    }

    const accountObj = web3.eth.accounts.privateKeyToAccount(privateKey);
    const senderAddress = accountObj.address;

    const senderBalanceWei = await web3.eth.getBalance(senderAddress);
    console.log(
      `[topup] Sender: ${senderAddress} | Balance: ${web3.utils.fromWei(
        senderBalanceWei,
        "ether",
      )} BNB`,
    );

    const minGasBNB = 0.0000258075;
    const toBalanceWei = await web3.eth.getBalance(to);
    const minGasWei = web3.utils.toWei(minGasBNB.toString(), "ether");

    console.log(
      `[topup] Target: ${to} | Balance: ${web3.utils.fromWei(
        toBalanceWei,
        "ether",
      )} BNB | Needs gas: ${BigInt(toBalanceWei) < BigInt(minGasWei)}`,
    );

    if (BigInt(toBalanceWei) < BigInt(minGasWei)) {
      const gasPrice = await web3.eth.getGasPrice();
      const nonce = await web3.eth.getTransactionCount(
        senderAddress,
        "pending",
      );

      const txObject = {
        nonce: web3.utils.toHex(nonce),
        to: to,
        value: "95807500000000", // 0.0000258075 BNB in wei
        gas: "100000",
        gasPrice: web3.utils.toHex(gasPrice),
        chainId: bscChainId,
      };

      const signed = await web3.eth.accounts.signTransaction(
        txObject,
        privateKey,
      );

      if (!signed.rawTransaction) {
        throw new Error("Failed to sign transaction");
      }

      const receipt = await web3.eth.sendSignedTransaction(
        signed.rawTransaction,
      );

      console.log(`[topup] TX sent: ${receipt.transactionHash}`);

      return res.json({
        isNeededGas: true,
        status: receipt.status && Number(receipt.status) === 1,
        txhash: receipt.transactionHash,
        error: null,
      });
    }

    // Target already has enough gas
    return res.json({
      isNeededGas: false,
      status: true,
      txhash: null,
      error: null,
    });
  } catch (err) {
    console.error("[topup] Error:", err.message);
    return res.status(500).json({
      isNeededGas: false,
      status: false,
      txhash: null,
      error: err.message || "Internal server error",
    });
  }
});

// ── 404 fallback ──
app.use((req, res) => {
  res.status(404).json({ error: "Route not found" });
});

app.listen(PORT, () => {
  console.log(`CardVault backend running on port ${PORT}`);
});
