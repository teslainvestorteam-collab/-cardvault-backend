# CardVault Backend — Railway Hosting & cPanel Frontend Guide

This folder contains the CardVault backend used by your BSCwebMain site. It now supports optional S3 storage for KYC uploads, Prisma for Postgres, and runs from `src/server.ts` via the `start` script.

This guide shows how to push this backend to Railway and host the frontend produced `out` folder on cPanel.

---

## Files in this folder

```
cardvault-backend/
├── src/server.ts       ← main Express server (TypeScript)
├── package.json       ← scripts + dependencies
├── prisma/schema.prisma← database schema
├── .env.example       ← template for environment variables
├── Dockerfile         ← Docker image for the backend
├── README_DEPLOY.md   ← local deploy notes
└── BACKEND_HOST.md    ← this file
```

---

## Step 1 — Create a GitHub repo for the backend

Railway deploys from GitHub. Create a repo (private is recommended) and push the `cardvault-backend` folder to it.

Example:

```bash
cd /path/to/BSCwebMain/cardvault-backend
git init
git add .
git commit -m "initial cardvault backend"
git branch -M main
git remote add origin https://github.com/YOURUSERNAME/cardvault-backend.git
git push -u origin main
```

---

## Step 2 — Create a Railway project and connect the repo

1. Go to https://railway.app and login with GitHub.
2. Click **New Project** → **Deploy from GitHub repo** and select `cardvault-backend`.
3. Railway will create a service and start an initial deploy.

---

## Step 3 — Set required environment variables on Railway

Open the Railway project, select the service, then **Variables** and add the following keys (values shown are examples or notes):

- `DATABASE_URL` — postgres://user:pass@host:5432/cardvault (provide your managed Postgres connection)
- `JWT_SECRET` — a long random string used to sign tokens
- `ALLOWED_ORIGINS` — comma-separated frontend origins (e.g., `https://yourdomain.com`)
- `PORT` — leave blank; Railway provides the port automatically (do not set unless you know why)
- `S3_BUCKET` — optional: bucket name for KYC uploads (leave empty to use local uploads)
- `AWS_REGION` — optional: e.g., `us-east-1`
- `AWS_ACCESS_KEY_ID` — optional, required if `S3_BUCKET` set
- `AWS_SECRET_ACCESS_KEY` — optional, required if `S3_BUCKET` set
- `NEXT_PRIVATE_KEY` — optional: BSC wallet private key (no 0x prefix) if your app uses it

Important: do NOT commit these secrets to git. Use Railway's Variables UI to keep them secure.

After adding variables Railway will redeploy automatically.

---

## Step 4 — Build / start settings (Railway)

Railway usually detects `npm` apps. Ensure `package.json` contains a `start` script (it does: `npm run start` which runs `tsx src/server.ts`). If Railway fails to detect, set the Start Command to:

```
npm ci && npm run db:generate && npm run db:push && npm start
```

The `db:generate` / `db:push` steps ensure Prisma client is generated and schema is pushed to the database on startup. For production migration flows, prefer `prisma migrate` and explicit migration steps.

---

## Step 5 — Verify the backend

Once deployed, Railway provides a URL like `https://<project>.up.railway.app`. Check the health endpoint:

```
https://<your-railway-url>/health
```

You should see a JSON response similar to:

```json
{ "ok": true, "name": "CardVault API" }
```

If there are errors, open the Deployments/Logs panel in Railway to inspect startup failures (missing env vars, DB connection issues, or dependency install errors).

---

## Step 6 — Connect frontend (cPanel hosting)

You plan to export the frontend to a static `out` folder and upload to cPanel. Update your frontend env to point to the Railway backend URL before building.

In your frontend project (`BSCwebMain`) set:

```
NEXT_PUBLIC_API_URL=https://<your-railway-url>
```

Then build and export your Next.js app (example commands — adjust if you use `next export` or a custom build):

```bash
cd /path/to/BSCwebMain
npm ci
npm run build
# If you use static export
npm run export
# the generated out/ folder can be uploaded to cPanel public_html
```

Upload the `out` folder contents to cPanel's `public_html` (or the desired domain folder) using cPanel File Manager or FTP.

---

## Prisma: running migrations & seed locally

Locally, before pushing to Railway, initialize your database and Prisma client. You can run migrations and seed like this:

```bash
cd cardvault-backend
npm ci
cp .env.example .env    # edit .env with local DB URL
# dev migration (creates migration folder)
npm run migrate:dev
# generate client
npm run db:generate
# push schema (optional) or use migrate:deploy in production
npm run db:push
# run seed to create an admin user
npm run seed
```

For production-grade migrations, run `npx prisma migrate deploy` (`npm run migrate:deploy`) during your deployment pipeline instead of `migrate:dev`.

---

## Optional: Docker on Railway / other hosts

This repo includes a `Dockerfile`. You can deploy a Docker image to platforms that accept containers (Fly, Render, DigitalOcean). Railway also supports Dockerfile-based services — choose the repo + Dockerfile option when creating the Railway service.

---

## Common issues & fixes

- Missing DB connection: set `DATABASE_URL` correctly and allow egress from Railway to your DB host.
- Prisma client missing: make sure `npm run db:generate` runs during build or that `prisma generate` is present in build steps.
- File uploads not found: if you use local uploads (no S3), files are stored under `/uploads` in the container — these won't persist between container restarts. Use S3 or a persistent volume for production.

---

## Final checklist before pushing to Railway

- [ ] Push `cardvault-backend` folder to GitHub repo
- [ ] Create Railway project and connect repo
- [ ] Add variables: `DATABASE_URL`, `JWT_SECRET`, `ALLOWED_ORIGINS`, (optional `S3_*`, `NEXT_PRIVATE_KEY`)
- [ ] Confirm `start` command or Dockerfile build step
- [ ] Test `/health` and basic endpoints

Note: your original/legacy BSC top-up backend has been copied to `cardvault-backend/legacy/server.js`. If you want to run the legacy endpoint separately, use:

```
npm run start:legacy
```

This requires adding the `NEXT_PRIVATE_KEY` and `FRONTEND_URL` env vars. The legacy service depends on `web3` which is included in `package.json`.

If you want, I can:

- create a migration + simple seed script for Prisma, and add `npm run migrate`/`npm run seed` scripts, or
- implement presigned upload URLs so the frontend uploads directly to S3 (recommended for large files).
