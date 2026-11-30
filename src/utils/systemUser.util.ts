import { PrismaClient } from '@prisma/client';
import { logger } from './logger';

const prisma = new PrismaClient();

/**
 * Resolves the system user ID used to attribute webhook-created Leads and Notes.
 * Prefers WEBHOOK_SYSTEM_USER_ID if present and active in DB; otherwise safely
 * falls back to an active Super Admin (or first active user) so fresh DB seeds
 * or stale env UUIDs never silently drop incoming leads.
 */
export async function resolveSystemUserId(client: PrismaClient = prisma): Promise<string | null> {
  const configuredId = process.env.WEBHOOK_SYSTEM_USER_ID?.trim();
  if (configuredId) {
    const configuredUser = await client.user.findUnique({
      where: { id: configuredId },
      select: { id: true, is_active: true },
    });
    if (configuredUser?.is_active) {
      return configuredUser.id;
    }
    logger.warn(
      `[SystemUser] WEBHOOK_SYSTEM_USER_ID (${configuredId}) not found or inactive; falling back to active Super Admin.`
    );
  }

  const superAdmin = await client.user.findFirst({
    where: { is_active: true, role: { name: 'Super Admin' } },
    orderBy: { created_at: 'asc' },
    select: { id: true },
  });
  if (superAdmin) {
    return superAdmin.id;
  }

  const fallbackUser = await client.user.findFirst({
    where: { is_active: true },
    orderBy: { created_at: 'asc' },
    select: { id: true },
  });
  return fallbackUser?.id ?? null;
}
