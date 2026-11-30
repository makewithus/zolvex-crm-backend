import { PrismaClient } from '@prisma/client';

/**
 * Shared PrismaClient singleton for all backend modules and workers.
 * Prevents exhausting Neon PostgreSQL connection pool limits from repeated
 * per-module instantiations while preserving hot-reload safety in dev.
 */
const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}

export default prisma;
