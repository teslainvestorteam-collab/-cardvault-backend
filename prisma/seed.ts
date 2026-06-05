import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  const adminEmail = process.env.SEED_ADMIN_EMAIL || 'admin@local.test';
  const adminPassword = process.env.SEED_ADMIN_PASSWORD || 'password123';

  const existing = await prisma.user.findUnique({ where: { email: adminEmail } });
  if (!existing) {
    const hash = await bcrypt.hash(adminPassword, 10);
    await prisma.user.create({
      data: {
        email: adminEmail,
        passwordHash: hash,
        role: 'ADMIN',
        firstName: 'Admin',
        lastName: 'User',
        referralCode: 'SEEDADM',
        kycCompleted: true,
        wallets: { create: { currency: 'BNB', balance: 0 } },
      },
    });
    console.log('Seeded admin user:', adminEmail);
  } else {
    console.log('Admin user already exists:', adminEmail);
  }
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
