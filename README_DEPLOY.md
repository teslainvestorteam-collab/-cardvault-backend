# CardVault Backend — Setup & Deployment

Quick start (local development)

1. Copy environment example to `.env` and edit values:
   - `DATABASE_URL` — Postgres connection string
   - `JWT_SECRET` — strong secret
   - Optional S3 settings: `S3_BUCKET`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`

2. Install dependencies and start in dev mode:

```bash
npm ci
npm run db:generate
npm run db:push
npm run dev
```

Production / Docker

- Build the container (from `cardvault-backend`):

```bash
docker build -t cardvault-backend .
```

- Run with the included `docker-compose.yml` at the project root (this starts Postgres and both backends):

```bash
# from project root (BSCwebMain)
docker-compose up --build
```

Notes on file storage

- If `S3_BUCKET` and AWS credentials are provided, uploaded KYC documents will be stored in S3 and the public URL will be recorded on the user record.
- If S3 is not configured, uploads are saved under the `uploads/` folder and served at `/uploads/...`.

Prisma & database

- Use these commands to generate and apply the Prisma schema when you change `prisma/schema.prisma`:

```bash
npm run db:generate
npm run db:push
```

Deploying to a host

- Managed hosts (Render, Railway, Fly.io) can build the repo from this Dockerfile or from the Node start script.
- Provide environment variables in the host UI and a managed Postgres database and S3/Spaces.

Security

- Keep `.env` out of git. Use host-provided environment variables for production.
- Use a strong `JWT_SECRET` and HTTPS.
