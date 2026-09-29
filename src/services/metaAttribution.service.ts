import { PrismaClient } from '@prisma/client';
import axios from 'axios';
import { logger } from '../utils/logger';

const prisma = new PrismaClient();

/**
 * Meta Click-to-WhatsApp Attribution Service
 *
 * Stores and resolves Meta ad attribution data captured from the WhatsApp webhook.
 * This service is COMPLETELY ISOLATED from the existing Lead, Booking, Invoice,
 * Payment, and Revenue workflows. It only reads from/writes to LeadAttribution.
 *
 * Architecture:
 *   1. On first inbound WhatsApp message from a Meta ad, referral data is available
 *      in the webhook payload's message.referral object.
 *   2. We store what's available immediately (ctwa_clid, source_id, etc.)
 *   3. Campaign/AdSet names are resolved asynchronously via Meta Graph API.
 *      If resolution fails, the stored raw IDs are still valuable for manual lookup.
 */

export interface ReferralData {
  ctwa_clid?: string;
  source_id?: string;      // The Meta Ad ID
  source_url?: string;
  source_type?: string;    // "ad", "post", etc.
  headline?: string;
  wa_phone_number_id?: string;
  first_wamid?: string;
  first_message_at?: Date;
}

/**
 * Creates or updates the LeadAttribution record for a given lead.
 * Uses upsert — safe to call multiple times (idempotent on lead_id).
 * Never throws — attribution failure must NEVER affect the calling lead workflow.
 */
export const upsertAttribution = async (lead_id: string, referral: ReferralData): Promise<void> => {
  try {
    await prisma.leadAttribution.upsert({
      where: { lead_id },
      create: {
        lead_id,
        ctwa_clid:          referral.ctwa_clid          ?? null,
        meta_ad_id:         referral.source_id          ?? null,
        source_url:         referral.source_url         ?? null,
        source_type:        referral.source_type        ?? null,
        headline:           referral.headline           ?? null,
        wa_phone_number_id: referral.wa_phone_number_id ?? null,
        first_wamid:        referral.first_wamid        ?? null,
        first_message_at:   referral.first_message_at   ?? null,
      },
      update: {
        // On subsequent messages from same lead, only update fields that are newly available
        // Do NOT overwrite existing ctwa_clid — first-touch attribution wins
        source_url:         referral.source_url         ?? undefined,
        source_type:        referral.source_type        ?? undefined,
        headline:           referral.headline           ?? undefined,
        wa_phone_number_id: referral.wa_phone_number_id ?? undefined,
      }
    });

    logger.info(`[MetaAttribution] Attribution stored for lead ${lead_id}`);

    // Trigger async campaign resolution if we have an Ad ID
    if (referral.source_id) {
      resolveCampaignMetadata(lead_id, referral.source_id).catch((err) => {
        // Non-blocking — Graph API failure is diagnostic only
        logger.warn(`[MetaAttribution] Campaign resolution failed for ad ${referral.source_id}: ${err.message}`);
      });
    }
  } catch (err: any) {
    // Attribution failure MUST NOT propagate — only log
    logger.error(`[MetaAttribution] Failed to upsert attribution for lead ${lead_id}: ${err.message}`);
  }
};

/**
 * Resolves Campaign ID, Campaign Name, Ad Set ID, and Ad Set Name from the Meta Graph API.
 * Called asynchronously after storing the initial attribution data.
 * Requires: META_ACCESS_TOKEN env var + ads_read permission on the Meta Ad Account.
 *
 * Graph API call:
 *   GET /{ad_id}?fields=name,adset{id,name,campaign{id,name}}&access_token={token}
 */
const resolveCampaignMetadata = async (lead_id: string, ad_id: string): Promise<void> => {
  const accessToken = process.env.META_ACCESS_TOKEN;
  const apiVersion  = process.env.META_WHATSAPP_API_VERSION ?? 'v18.0';
  const baseUrl     = process.env.META_WHATSAPP_BASE_URL ?? 'https://graph.facebook.com';

  if (!accessToken) {
    logger.warn('[MetaAttribution] META_ACCESS_TOKEN not set — skipping campaign resolution.');
    return;
  }

  const url = `${baseUrl}/${apiVersion}/${ad_id}`;
  const response = await axios.get(url, {
    timeout: 8000,
    params: {
      fields: 'name,adset{id,name,campaign{id,name}}',
      access_token: accessToken,
    }
  });

  const data = response.data;
  const adName       = data?.name              ?? null;
  const adsetId      = data?.adset?.id         ?? null;
  const adsetName    = data?.adset?.name       ?? null;
  const campaignId   = data?.adset?.campaign?.id   ?? null;
  const campaignName = data?.adset?.campaign?.name ?? null;

  await prisma.leadAttribution.update({
    where: { lead_id },
    data: {
      meta_ad_name:      adName,
      meta_adset_id:     adsetId,
      meta_adset_name:   adsetName,
      meta_campaign_id:  campaignId,
      meta_campaign_name: campaignName,
      resolved_at:       new Date(),
    }
  });

  logger.info(`[MetaAttribution] Campaign resolved for lead ${lead_id}: campaign="${campaignName}", adset="${adsetName}", ad="${adName}"`);
};

/**
 * Retrieves the attribution record for a given lead.
 * Returns null if the lead has no attribution (e.g., organic/non-ad leads).
 */
export const getAttributionByLeadId = async (lead_id: string) => {
  return prisma.leadAttribution.findUnique({ where: { lead_id } });
};

/**
 * Retrieves the attribution record for a given Lead by tracing through a Booking.
 * Used by the CAPI service to fetch attribution for booking/revenue events.
 * Returns null if the booking's lead has no attribution.
 */
export const getAttributionByBookingId = async (booking_id: string) => {
  const booking = await prisma.booking.findUnique({
    where: { id: booking_id },
    select: { lead_id: true }
  });
  if (!booking?.lead_id) return null;
  return prisma.leadAttribution.findUnique({ where: { lead_id: booking.lead_id } });
};

/**
 * Retrieves attribution by tracing Invoice → Booking → Lead.
 * Used for Purchase/Revenue CAPI events.
 */
export const getAttributionByInvoiceId = async (invoice_id: string) => {
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoice_id },
    select: { booking_id: true }
  });
  if (!invoice?.booking_id) return null;
  return getAttributionByBookingId(invoice.booking_id);
};
