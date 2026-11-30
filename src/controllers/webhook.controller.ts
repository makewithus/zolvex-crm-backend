/**
 * WEBSITE LEAD WEBHOOK CONTROLLER
 *
 * Receives lead submissions from the client's website form.
 * Calls the existing createLead() service — no new business logic.
 *
 * Security:
 *   - Verifies X-Webhook-Secret header (constant-time comparison)
 *   - Feature-flagged: WEBSITE_WEBHOOK_ENABLED must be 'true'
 *   - Rate-limited at route level
 *   - Always responds 200 before processing (idempotent intake)
 *
 * Lead source: 'WebsiteForm' (already in the LeadSource enum)
 */

import { Request, Response } from 'express';
import * as crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import * as leadService from '../services/lead.service';
import { logger } from '../utils/logger';
import { getPhoneLookupCandidates } from '../utils/phone.util';
import { resolveSystemUserId } from '../utils/systemUser.util';

const prisma = new PrismaClient();

/**
 * POST /api/v1/webhook/lead
 * Public endpoint — verified by X-Webhook-Secret header only.
 */
export const receiveWebsiteLead = async (req: Request, res: Response) => {
  // Feature flag check
  if (process.env.WEBSITE_WEBHOOK_ENABLED !== 'true') {
    return res.status(404).json({ error: 'Not found' });
  }

  // Always respond 200 first (prevent retries on slow processing)
  res.status(200).json({ received: true });

  try {
    // Verify secret safely (constant-time comparison with explicit length guard)
    const incomingSecret = (req.headers['x-webhook-secret'] as string) || '';
    const expectedSecret = process.env.WEBSITE_WEBHOOK_SECRET || '';
    const incomingBuf = Buffer.from(incomingSecret, 'utf8');
    const expectedBuf = Buffer.from(expectedSecret, 'utf8');

    if (
      !incomingSecret ||
      !expectedSecret ||
      incomingBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(incomingBuf, expectedBuf)
    ) {
      logger.warn('[WebhookLead] Invalid webhook secret — request rejected');
      return;
    }

    const { phone, name, service_id, city_id, message } = req.body;

    if (!phone) {
      logger.warn('[WebhookLead] Missing phone — skipping lead creation');
      return;
    }

    const systemUserId = await resolveSystemUserId(prisma);
    if (!systemUserId) {
      logger.error('[WebhookLead] No active system user available to attribute lead ownership.');
      return;
    }

    const phoneCandidates = getPhoneLookupCandidates(String(phone));
    const existingCustomer = await prisma.customer.findFirst({
      where: { phone: { in: phoneCandidates } },
      orderBy: { created_at: 'asc' },
      select: { phone: true },
    });

    const lead = await leadService.createLead({
      phone: existingCustomer?.phone || String(phone).trim(),
      name: name || null,
      source: 'WebsiteForm',
      city_id: city_id || null,
      service_id: service_id || null,
    }, systemUserId);

    if (message && typeof message === 'string' && message.trim()) {
      await leadService.createLeadNote(lead.id, `Website Form: ${message.trim()}`, systemUserId);
    }

    logger.info(`[WebhookLead] Lead created for phone ${phone} from WebsiteForm`);
  } catch (err: any) {
    // Never throw — the 200 response is already sent
    logger.error(`[WebhookLead] Failed to create lead: ${err.message}`);
  }
};

/**
 * GET /api/v1/webhook/lead
 * Health check for the webhook endpoint (allows the website to verify it's live)
 */
export const webhookHealth = (_req: Request, res: Response) => {
  if (process.env.WEBSITE_WEBHOOK_ENABLED !== 'true') {
    return res.status(404).json({ error: 'Not found' });
  }
  res.json({ status: 'ok', endpoint: 'website-lead-webhook' });
};
