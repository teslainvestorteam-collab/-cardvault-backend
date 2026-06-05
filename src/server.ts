import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import multer from 'multer';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { PrismaClient, Role, CardStatus, DepositStatus, CardRequestStatus } from '@prisma/client';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
const uploadDir = path.join(__dirname, '../../uploads');

if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

// Use memory storage so we can optionally upload to S3, with a disk fallback
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
    cb(null, allowed.includes(file.mimetype));
  },
});

// S3 client (optional) — initialize only when S3_BUCKET provided
const S3_BUCKET = process.env.S3_BUCKET;
const AWS_REGION = process.env.AWS_REGION || 'us-east-1';
const s3 = S3_BUCKET
  ? new S3Client({ region: AWS_REGION, credentials: process.env.AWS_ACCESS_KEY_ID ? { accessKeyId: process.env.AWS_ACCESS_KEY_ID, secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY } : undefined })
  : null;

const prisma = new PrismaClient();
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret';

// ── CORS ──────────────────────────────────────────────────────────────────
const allowedOrigins = (process.env.ALLOWED_ORIGINS || 'http://localhost:3000')
  .split(',')
  .map((o) => o.trim());

app.use(cors({ origin: allowedOrigins, credentials: true }));
app.use(express.json());
app.use('/uploads', express.static(uploadDir));

// ── Types ─────────────────────────────────────────────────────────────────
type AuthUser = { id: string; role: Role; email: string };

function tokenFor(user: AuthUser) {
  return jwt.sign(user, JWT_SECRET, { expiresIn: '7d' });
}

function auth(requiredRole?: Role) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return res.status(401).json({ error: 'Missing token' });
    try {
      const decoded = jwt.verify(token, JWT_SECRET) as AuthUser;
      if (requiredRole && decoded.role !== requiredRole) {
        return res.status(403).json({ error: 'Admin only' });
      }
      (req as any).user = decoded;
      next();
    } catch {
      res.status(401).json({ error: 'Invalid token' });
    }
  };
}

function maskCard(number: string) {
  return `**** **** **** ${number.replace(/\s/g, '').slice(-4)}`;
}

const publicUserSelect: any = {
  id: true, email: true, role: true, status: true, referralCode: true,
  firstName: true, lastName: true, dateOfBirth: true, kycCompleted: true,
  walletAddress: true, phoneNumber: true, address: true,
  kycDocumentName: true, kycDocumentPath: true,
};

// Helper to wrap async route handlers and forward errors to Express
function asyncHandler(fn: (req: express.Request, res: express.Response, next: express.NextFunction) => Promise<any>) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

// ── HEALTH ────────────────────────────────────────────────────────────────
app.get('/health', (_, res) => res.json({ ok: true, name: 'CardVault API' }));

// ── AUTH ──────────────────────────────────────────────────────────────────
app.post('/auth/register', async (req, res) => {
  try {
    const body = z.object({
      firstName: z.string().trim().min(1),
      lastName: z.string().trim().min(1),
      dateOfBirth: z.string().min(1),
      email: z.string().email(),
      password: z.string().min(8),
    }).parse(req.body);

    const dob = new Date(body.dateOfBirth);
    if (Number.isNaN(dob.getTime())) return res.status(400).json({ error: 'Invalid date of birth' });

    const existing = await prisma.user.findUnique({ where: { email: body.email } });
    if (existing) return res.status(409).json({ error: 'Email already registered' });

    const passwordHash = await bcrypt.hash(body.password, 10);
    const user = await prisma.user.create({
      data: {
        email: body.email, passwordHash,
        firstName: body.firstName, lastName: body.lastName,
        dateOfBirth: dob, kycCompleted: true,
        referralCode: Math.random().toString(36).slice(2, 10).toUpperCase(),
        wallets: { create: { currency: 'BNB', balance: 0 } },
      },
    });

    res.json({
      token: tokenFor({ id: user.id, role: user.role, email: user.email }),
      user: { id: user.id, email: user.email, role: user.role, firstName: user.firstName, lastName: user.lastName, dateOfBirth: user.dateOfBirth, kycCompleted: user.kycCompleted, walletAddress: user.walletAddress },
    });
  } catch (err: any) {
    res.status(400).json({ error: err.message || 'Registration failed' });
  }
});

app.post('/auth/login', async (req, res) => {
  try {
    const body = z.object({ email: z.string().email(), password: z.string() }).parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: body.email } });
    if (!user) return res.status(401).json({ error: 'Invalid login' });
    const ok = await bcrypt.compare(body.password, user.passwordHash);
    if (!ok) return res.status(401).json({ error: 'Invalid login' });
    res.json({
      token: tokenFor({ id: user.id, role: user.role, email: user.email }),
      user: { id: user.id, email: user.email, role: user.role },
    });
  } catch (err: any) {
    res.status(400).json({ error: err.message || 'Login failed' });
  }
});

// ── ME ────────────────────────────────────────────────────────────────────
app.get('/me', auth(), asyncHandler(async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: (req as any).user.id }, select: publicUserSelect });
  res.json(user);
}));

app.patch('/me/account-info', auth(), asyncHandler(async (req, res) => {
  const body = z.object({
    phoneNumber: z.string().trim().regex(/^\+?[0-9]*$/).optional(),
    address: z.string().trim().optional(),
  }).parse(req.body);
  const user = await prisma.user.update({
    where: { id: (req as any).user.id },
    data: { phoneNumber: body.phoneNumber || null, address: body.address || null },
    select: publicUserSelect,
  });
  res.json(user);
}));

app.post('/me/kyc-document', auth(), upload.single('document'), asyncHandler(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

  let storedPath = '';
  let storedName = req.file.originalname;

  if (s3) {
    // upload buffer to S3
    const key = `kyc/${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(req.file.originalname)}`;
    await s3.send(new PutObjectCommand({ Bucket: S3_BUCKET!, Key: key, Body: req.file.buffer, ContentType: req.file.mimetype }));
    // construct public URL (best-effort). If your bucket is private, use presigned URLs instead.
    const url = AWS_REGION === 'us-east-1'
      ? `https://${S3_BUCKET}.s3.amazonaws.com/${key}`
      : `https://${S3_BUCKET}.s3.${AWS_REGION}.amazonaws.com/${key}`;
    storedPath = url;
  } else {
    // fallback: write to local uploads folder
    const uniqueName = Date.now() + '-' + Math.round(Math.random() * 1e9) + path.extname(req.file.originalname);
    const outPath = path.join(uploadDir, uniqueName);
    await fs.promises.writeFile(outPath, req.file.buffer);
    storedPath = `/uploads/${uniqueName}`;
    storedName = req.file.originalname;
  }

  const user = await prisma.user.update({
    where: { id: (req as any).user.id },
    data: { kycDocumentName: storedName, kycDocumentPath: storedPath },
    select: publicUserSelect,
  });
  res.json(user);
}));

app.patch('/me/kyc', auth(), asyncHandler(async (req, res) => {
  const body = z.object({
    firstName: z.string().trim().min(1),
    lastName: z.string().trim().min(1),
    dateOfBirth: z.string().min(1),
    walletAddress: z.string().optional(),
  }).parse(req.body);
  const dob = new Date(body.dateOfBirth);
  if (Number.isNaN(dob.getTime())) return res.status(400).json({ error: 'Invalid date of birth' });
  const user = await prisma.user.update({
    where: { id: (req as any).user.id },
    data: { firstName: body.firstName, lastName: body.lastName, dateOfBirth: dob, walletAddress: body.walletAddress ?? undefined, kycCompleted: true },
    select: publicUserSelect,
  });
  res.json(user);
}));

// ── WALLET ────────────────────────────────────────────────────────────────
app.get('/wallet', auth(), asyncHandler(async (req, res) => {
  const wallets = await prisma.wallet.findMany({ where: { userId: (req as any).user.id } });
  res.json(wallets);
}));

// ── DEPOSITS ──────────────────────────────────────────────────────────────
app.post('/deposits', auth(), asyncHandler(async (req, res) => {
  const body = z.object({ amount: z.coerce.number().positive(), txHash: z.string().optional() }).parse(req.body);
  const deposit = await prisma.deposit.create({
    data: { userId: (req as any).user.id, amount: body.amount, txHash: body.txHash, currency: 'BNB', network: 'BNB Smart Chain' },
  });
  res.json(deposit);
}));

app.get('/deposits', auth(), asyncHandler(async (req, res) => {
  const deposits = await prisma.deposit.findMany({ where: { userId: (req as any).user.id }, orderBy: { createdAt: 'desc' } });
  res.json(deposits);
}));

// ── CARDS ─────────────────────────────────────────────────────────────────
app.get('/cards', auth(), asyncHandler(async (req, res) => {
  const cards = await prisma.card.findMany({ where: { userId: (req as any).user.id }, orderBy: { createdAt: 'desc' } });
  res.json(cards.map((c) => ({ ...c, maskedCard: maskCard(c.cardNumber) })));
}));

app.patch('/cards/:id/freeze', auth(), asyncHandler(async (req, res) => {
  const userId = (req as any).user.id;
  const card = await prisma.card.findUnique({ where: { id: req.params.id } });
  if (!card || card.userId !== userId) return res.status(404).json({ error: 'Card not found' });
  const updated = await prisma.card.update({ where: { id: req.params.id }, data: { status: CardStatus.FROZEN } });
  res.json(updated);
}));

app.patch('/cards/:id/unfreeze', auth(), asyncHandler(async (req, res) => {
  const userId = (req as any).user.id;
  const card = await prisma.card.findUnique({ where: { id: req.params.id } });
  if (!card || card.userId !== userId) return res.status(404).json({ error: 'Card not found' });
  const updated = await prisma.card.update({ where: { id: req.params.id }, data: { status: CardStatus.ACTIVE } });
  res.json(updated);
}));

// ── CARD REQUESTS ─────────────────────────────────────────────────────────
app.post('/card-requests', auth(), asyncHandler(async (req, res) => {
  const body = z.object({
    network: z.enum(['VISA', 'MASTERCARD']),
    preferredLimit: z.coerce.number().positive(),
    notes: z.string().optional(),
    walletAddress: z.string().trim().min(6),
  }).parse(req.body);

  const user = await prisma.user.findUnique({ where: { id: (req as any).user.id }, select: { walletAddress: true } });
  if (!user) return res.status(404).json({ error: 'User not found' });
  if (!user.walletAddress) return res.status(400).json({ error: 'Connect and save your wallet before requesting a card.' });

  const request = await prisma.cardRequest.create({
    data: { userId: (req as any).user.id, network: body.network, preferredLimit: body.preferredLimit, notes: body.notes, status: CardRequestStatus.PENDING },
  });
  res.json(request);
}));

app.get('/card-requests', auth(), asyncHandler(async (req, res) => {
  const requests = await prisma.cardRequest.findMany({ where: { userId: (req as any).user.id }, orderBy: { createdAt: 'desc' } });
  res.json(requests);
}));

// ── TRANSACTIONS ──────────────────────────────────────────────────────────
app.get('/transactions', auth(), asyncHandler(async (req, res) => {
  const transactions = await prisma.transaction.findMany({ where: { userId: (req as any).user.id }, orderBy: { createdAt: 'desc' } });
  res.json(transactions);
}));

// ── ADMIN USERS ───────────────────────────────────────────────────────────
app.get('/admin/users', auth(Role.ADMIN), asyncHandler(async (_, res) => {
  const users = await prisma.user.findMany({
    select: { id: true, email: true, role: true, status: true, createdAt: true, firstName: true, lastName: true, dateOfBirth: true, kycCompleted: true, walletAddress: true },
    orderBy: { createdAt: 'desc' },
  });
  res.json(users);
}));

app.get('/admin/kyc-users', auth(Role.ADMIN), asyncHandler(async (_, res) => {
  const users = await prisma.user.findMany({ select: publicUserSelect, orderBy: { createdAt: 'desc' } });
  res.json(users);
}));

// ── ADMIN CARDS ───────────────────────────────────────────────────────────
app.post('/admin/cards', auth(Role.ADMIN), asyncHandler(async (req, res) => {
  const body = z.object({
    userId: z.string(),
    nickname: z.string().min(1),
    cardholder: z.string().min(1),
    cardNumber: z.string().min(12),
    expiryMonth: z.string().min(2).max(2),
    expiryYear: z.string().min(2).max(4),
    cvv: z.string().min(3).max(4),
    balance: z.coerce.number().default(0),
    provider: z.string().default('Manual'),
    notes: z.string().optional(),
  }).parse(req.body);
  const card = await prisma.card.create({ data: body });
  res.json(card);
}));

app.get('/admin/cards', auth(Role.ADMIN), asyncHandler(async (_, res) => {
  const cards = await prisma.card.findMany({ include: { user: { select: { email: true } } }, orderBy: { createdAt: 'desc' } });
  res.json(cards.map((c) => ({ ...c, maskedCard: maskCard(c.cardNumber) })));
}));

// ── ADMIN CARD REQUESTS ───────────────────────────────────────────────────
app.get('/admin/card-requests', auth(Role.ADMIN), asyncHandler(async (_, res) => {
  const requests = await prisma.cardRequest.findMany({
    include: { user: { select: { email: true, firstName: true, lastName: true, dateOfBirth: true, kycCompleted: true, walletAddress: true } } },
    orderBy: { createdAt: 'desc' },
  });
  res.json(requests);
}));

app.patch('/admin/card-requests/:id/approve', auth(Role.ADMIN), asyncHandler(async (req, res) => {
  const request = await prisma.cardRequest.update({ where: { id: req.params.id }, data: { status: CardRequestStatus.APPROVED } });
  res.json(request);
}));

app.patch('/admin/card-requests/:id/reject', auth(Role.ADMIN), asyncHandler(async (req, res) => {
  const request = await prisma.cardRequest.update({ where: { id: req.params.id }, data: { status: CardRequestStatus.REJECTED } });
  res.json(request);
}));

// ── ADMIN DEPOSITS ────────────────────────────────────────────────────────
app.get('/admin/deposits', auth(Role.ADMIN), asyncHandler(async (_, res) => {
  const deposits = await prisma.deposit.findMany({ include: { user: { select: { email: true } } }, orderBy: { createdAt: 'desc' } });
  res.json(deposits);
}));

app.patch('/admin/deposits/:id/confirm', auth(Role.ADMIN), asyncHandler(async (req, res) => {
  const deposit = await prisma.deposit.findUnique({ where: { id: req.params.id } });
  if (!deposit || deposit.status !== DepositStatus.PENDING) return res.status(404).json({ error: 'Pending deposit not found' });

  await prisma.$transaction([
    prisma.deposit.update({ where: { id: deposit.id }, data: { status: DepositStatus.CONFIRMED } }),
    prisma.wallet.update({
      where: { userId_currency: { userId: deposit.userId, currency: 'BNB' } },
      data: { balance: { increment: deposit.amount } },
    }),
  ]);
  res.json({ ok: true });
}));

app.patch('/admin/deposits/:id/reject', auth(Role.ADMIN), asyncHandler(async (req, res) => {
  const deposit = await prisma.deposit.update({ where: { id: req.params.id }, data: { status: DepositStatus.REJECTED } });
  res.json(deposit);
}));

// Global error handler
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('Unhandled error:', err);
  res.status(err?.status || 500).json({ error: err?.message || 'Internal server error' });
});

// ── START ─────────────────────────────────────────────────────────────────
const port = Number(process.env.PORT || 4000);
app.listen(port, () => console.log(`CardVault API running on http://localhost:${port}`));
