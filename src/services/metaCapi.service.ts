import { PrismaClient, Prisma } from '@prisma/client';
import axios from 'axios';
import * as crypto from 'crypto';
import { logger } from '../utils/logger';

const prisma = new PrismaClient();

/**
 * Meta Conversions API (CAPI) Service
 *
 * Sends conversion events to Meta's Conversions API endpoint.
 *
 * CRITICAL SAFETY RULE:
 *   This service is fire-and-forget. Every public function catches all errors
 *   and never throws into the calling CRM workflow (Lead, Booking, Invoice, Payment).
 *   A Meta API outage MUST NEVER fail a CRM transaction.
 *
 * Architecture:
 *   1. CRM lifecycle event fires (Booking.Created, Job.Completed, Payment.Received)
 *   2. metaCapiAutomations.ts subscribes to these events
 *   3. This service is called asynchronously — it stores the event in MetaConversionEvent first
 *   4. Then it attempts to send to Meta immediately
 *   5. If Meta fails, the record remains PENDING for retry
 *
 * Meta CAPI endpoint:
 *   POST https://graph.facebook.com/{version}/{DATASET_ID}/events
 *
 * Action source for Click-to-WhatsApp:
 *   action_source: "business_messaging"
 *   messaging_channel: "whatsapp"
 *
 * Required env vars:
 *   META_CAPI_DATASET_ID  — from Meta Events Manager
 *   META_ACCESS_TOKEN     — System User token with ads_management permission
 *   META_WHATSAPP_API_VERSION (optional, defaults to v18.0)
 */

export interface CapiEventInput {
  event_name: string;         // "Lead" | "InitiateCheckout" | "Purchase"
  event_id: string;           // Idempotency key — unique per lifecycle action
  reference_type: string;     // "lead" | "booking" | "invoice"
  reference_id: string;       // CRM record UUID
  ctwa_clid?: string | null;
  lead_id?: string | null;
  value?: number | null;
  currency?: string;
  customer_phone?: string | null;  // For hashed matching
}

/**
 * Queues and attempts to send a conversion event to Meta CAPI.
 * This is the primary entry point — always fire-and-forget safe.
 */
export const queueAndSendCapiEvent = async (input: CapiEventInput): Promise<void> => {
  const datasetId = process.env.META_CAPI_DATASET_ID;

  // If no dataset configured — skip silently (not an error state)
  if (!datasetId) {
    logger.warn('[MetaCAPI] META_CAPI_DATASET_ID not configured — CAPI events disabled. Skipping.');
    return;
  }

  try {
    // Step 1: Upsert idempotency record — prevents duplicate events
    let record = await prisma.metaConversionEvent.findUnique({
      where: { event_id: input.event_id }
    });

    if (record && (record.status === 'SENT' || record.status === 'SKIPPED')) {
      logger.info(`[MetaCAPI] Event ${input.event_id} already ${record.status} — skipping duplicate.`);
      return;
    }

    if (!record) {
      record = await prisma.metaConversionEvent.create({
        data: {
          event_name:     input.event_name,
          event_id:       input.event_id,
          reference_type: input.reference_type,
          reference_id:   input.reference_id,
          ctwa_clid:      input.ctwa_clid    ?? null,
          lead_id:        input.lead_id      ?? null,
          value:          input.value        ? new Prisma.Decimal(input.value) : null,
          currency:       input.currency     ?? 'INR',
          status:         'PENDING',
        }
      });
    }

    // Step 2: Build the CAPI payload
    const eventTime = Math.floor(Date.now() / 1000);
    const payload = buildCapiPayload(input, eventTime);

    // Step 3: Send to Meta
    const accessToken = process.env.META_ACCESS_TOKEN;
    const apiVersion  = process.env.META_WHATSAPP_API_VERSION ?? 'v18.0';
    const baseUrl     = process.env.META_WHATSAPP_BASE_URL ?? 'https://graph.facebook.com';
    const url         = `${baseUrl}/${apiVersion}/${datasetId}/events`;

    if (!accessToken) {
      logger.warn('[MetaCAPI] META_ACCESS_TOKEN not configured — CAPI event queued but not sent.');
      return;
    }

    await axios.post(url, payload, {
      timeout: 10000,
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type':  'application/json',
      }
    });

    // Step 4: Mark as SENT
    await prisma.metaConversionEvent.update({
      where: { event_id: input.event_id },
      data: {
        status:   'SENT',
        sent_at:  new Date(),
        attempts: { increment: 1 },
        error:    null,
      }
    });

    logger.info(`[MetaCAPI] Sent event "${input.event_name}" for ${input.reference_type}=${input.reference_id}`);

  } catch (err: any) {
    // Step 5: On failure — update record for retry visibility. Never throw.
    logger.error(`[MetaCAPI] Failed to send event "${input.event_name}": ${err.message}`);
    try {
      await prisma.metaConversionEvent.update({
        where:  { event_id: input.event_id },
        data:   {
          status:   'FAILED',
          attempts: { increment: 1 },
          error:    err.message?.slice(0, 500) ?? 'Unknown error',
        }
      }).catch(() => {/* If DB update fails, just log — never throw */});
    } catch {/* silently swallow */}
  }
};

/**
 * Builds the Meta CAPI event payload.
 * Uses action_source: "business_messaging" — the correct source for Click-to-WhatsApp.
 * DO NOT use "website" for WhatsApp-originated conversions.
 */
const buildCapiPayload = (input: CapiEventInput, eventTime: number) => {
  const userData: Record<string, any> = {};

  // Hash phone number for customer matching (SHA-256, E.164 format)
  if (input.customer_phone) {
    const normalized = input.customer_phone.replace(/\D/g, '');
    userData.ph = [crypto.createHash('sha256').update(normalized).digest('hex')];
  }

  // Click-to-WhatsApp attribution identifier
  if (input.ctwa_clid) {
    userData.ctwa_clid = input.ctwa_clid;
  }

  const eventData: Record<string, any> = {
    event_name:     input.event_name,
    event_time:     eventTime,
    event_id:       input.event_id,        // Meta deduplication key
    action_source:  'business_messaging',  // Correct for WhatsApp CTWA attribution
    messaging_channel: 'whatsapp',
    user_data:      userData,
  };

  // Add value/currency for revenue events only
  if (input.value != null && input.event_name === 'Purchase') {
    eventData.custom_data = {
      currency: input.currency ?? 'INR',
      value:    Number(input.value).toFixed(2),
    };
  }

  return {
    data: [eventData],
    // test_event_code: process.env.META_CAPI_TEST_CODE ?? undefined, // Uncomment for testing
  };
};
