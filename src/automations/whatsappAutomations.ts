import { eventBus } from '../events/eventBus';
import { logger } from '../utils/logger';
import * as leadService from '../services/lead.service';
import * as metaAttribution from '../services/metaAttribution.service';
import * as whatsappService from '../services/whatsapp.service';
import { PrismaClient } from '@prisma/client';
import { getPhoneLookupCandidates } from '../utils/phone.util';
import { resolveSystemUserId } from '../utils/systemUser.util';

const prisma = new PrismaClient();

export interface WhatsAppMessageReceivedPayload {
  phone: string;
  name: string;
  text: string;
  // Additive attribution fields — undefined for organic messages
  referral?: any;
  wa_phone_number_id?: string;
  first_message_at?: Date;
  first_wamid?: string;
}

export const handleWhatsAppMessageReceived = async (
  payload: WhatsAppMessageReceivedPayload,
  deps: {
    prismaClient?: PrismaClient;
    leadSvc?: typeof leadService;
    attributionSvc?: typeof metaAttribution;
    waSvc?: typeof whatsappService;
    getSystemUserId?: () => Promise<string | null>;
  } = {}
) => {
  const db = deps.prismaClient ?? prisma;
  const leadSvc = deps.leadSvc ?? leadService;
  const attributionSvc = deps.attributionSvc ?? metaAttribution;
  const waSvc = deps.waSvc ?? whatsappService;
  const getSysUser = deps.getSystemUserId ?? (() => resolveSystemUserId(db));

  try {
    const systemUserId = await getSysUser();
    if (!systemUserId) {
      throw new Error('No active system user found (WEBHOOK_SYSTEM_USER_ID missing/invalid and no active Super Admin). Cannot attribute Lead ownership.');
    }

    const phoneCandidates = getPhoneLookupCandidates(payload.phone);

    // ── Scoped WhatsApp duplicate guard (Preserved Business Rule) ─────────
    // Matches existing customers across +91 / 91 / 10-digit formats.
    // If an open (non-Lost, non-Booked) Lead already exists for this customer,
    // do NOT create a duplicate. Attach the note to the existing lead.
    const matchingCustomers = await db.customer.findMany({
      where: { phone: { in: phoneCandidates } },
      orderBy: { created_at: 'asc' }
    });

    const preferredCustomer =
      matchingCustomers.find(c => c.phone === payload.phone) ?? matchingCustomers[0] ?? null;

    if (matchingCustomers.length > 0) {
      const customerIds = matchingCustomers.map(c => c.id);
      const openLead = await db.lead.findFirst({
        where: {
          customer_id: { in: customerIds },
          status: { notIn: ['Lost', 'Booked'] }
        },
        orderBy: { created_at: 'desc' }
      });

      if (openLead) {
        logger.info(`[WhatsAppAutomations] Open lead found for ${payload.phone} — attaching note, skipping duplicate lead creation.`);
        if (payload.text) {
          await leadSvc.createLeadNote(openLead.id, `WhatsApp: ${payload.text}`, systemUserId);
        }

        // Still update attribution if this is a Click-to-WhatsApp message
        if (payload.referral?.ctwa_clid) {
          await attributionSvc.upsertAttribution(openLead.id, {
            ctwa_clid:          payload.referral.ctwa_clid,
            source_id:          payload.referral.source_id,
            source_url:         payload.referral.source_url,
            source_type:        payload.referral.source_type,
            headline:           payload.referral.headline,
            wa_phone_number_id: payload.wa_phone_number_id,
            first_wamid:        payload.first_wamid,
            first_message_at:   payload.first_message_at,
          });
        }

        await waSvc.linkCustomerToThreads(payload.phone, openLead.customer_id);
        return;
      }
    }
    // ── End duplicate guard ───────────────────────────────────────────────

    // Reuse existing customer phone format if matched to avoid creating duplicate Customer rows
    const canonicalPhone = preferredCustomer?.phone || payload.phone;
    const incomingName = payload.name?.trim();
    const resolvedName =
      incomingName ||
      (preferredCustomer?.name ? undefined : 'WhatsApp User');

    const lead = await leadSvc.createLead({
      phone: canonicalPhone,
      name: resolvedName,
      source: 'WhatsApp',
    }, systemUserId);

    // Attach the WhatsApp message text as a LeadNote on the newly created lead
    if (payload.text) {
      await leadSvc.createLeadNote(lead.id, `WhatsApp: ${payload.text}`, systemUserId);
    }

    // ── ADDITIVE: Store Meta Click-to-WhatsApp attribution if available ──
    if (payload.referral?.ctwa_clid) {
      await attributionSvc.upsertAttribution(lead.id, {
        ctwa_clid:          payload.referral.ctwa_clid,
        source_id:          payload.referral.source_id,
        source_url:         payload.referral.source_url,
        source_type:        payload.referral.source_type,
        headline:           payload.referral.headline,
        wa_phone_number_id: payload.wa_phone_number_id,
        first_wamid:        payload.first_wamid,
        first_message_at:   payload.first_message_at,
      });
    }
    // ── End attribution storage ───────────────────────────────────────────

    await waSvc.linkCustomerToThreads(payload.phone, lead.customer_id);
    logger.info(`[WhatsAppAutomations] Lead evaluated/created for ${canonicalPhone}`);
  } catch (error: any) {
    logger.error(`[WhatsAppAutomations] Failed to process incoming WhatsApp message for lead: ${error.message}`);
  }
};

export const registerWhatsAppAutomations = () => {
  logger.info('[Automations] Registering WhatsApp Automations...');

  if (!process.env.WEBHOOK_SYSTEM_USER_ID) {
    logger.warn('[Automations] WEBHOOK_SYSTEM_USER_ID is not configured; will resolve fallback Super Admin dynamically.');
  }

  eventBus.subscribe('WhatsApp.MessageReceived', (payload: WhatsAppMessageReceivedPayload) =>
    handleWhatsAppMessageReceived(payload)
  );
};
