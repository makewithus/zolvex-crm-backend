import { eventBus } from '../events/eventBus';
import { logger } from '../utils/logger';
import * as leadService from '../services/lead.service';
import * as metaAttribution from '../services/metaAttribution.service';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const SYSTEM_USER_ID = process.env.WEBHOOK_SYSTEM_USER_ID;

export const registerWhatsAppAutomations = () => {
  logger.info('[Automations] Registering WhatsApp Automations...');

  if (!SYSTEM_USER_ID) {
    logger.error('[Automations] FATAL: WEBHOOK_SYSTEM_USER_ID is not configured. WhatsApp automations will fail.');
  }

  eventBus.subscribe('WhatsApp.MessageReceived', async (payload: {
    phone: string;
    name: string;
    text: string;
    // Additive attribution fields — undefined for organic messages
    referral?: any;
    wa_phone_number_id?: string;
    first_message_at?: Date;
    first_wamid?: string;
  }) => {
    try {
      if (!SYSTEM_USER_ID) {
        throw new Error('WEBHOOK_SYSTEM_USER_ID is missing from environment. Cannot attribute Lead ownership.');
      }

      // ── Scoped WhatsApp duplicate guard ──────────────────────────────────
      // This guard is ONLY in the WhatsApp automation path.
      // The global leadService.createLead() behavior is UNCHANGED.
      // Business rule: if an open (non-Lost, non-Booked) Lead already exists
      // for this phone, do NOT create a duplicate. Attach the note to the existing lead.
      const existingCustomer = await prisma.customer.findFirst({ where: { phone: payload.phone } });
      if (existingCustomer) {
        const openLead = await prisma.lead.findFirst({
          where: {
            customer_id: existingCustomer.id,
            status: { notIn: ['Lost', 'Booked'] }
          },
          orderBy: { created_at: 'desc' }
        });

        if (openLead) {
          logger.info(`[WhatsAppAutomations] Open lead found for ${payload.phone} — attaching note, skipping duplicate lead creation.`);
          if (payload.text) {
            await leadService.createLeadNote(openLead.id, `WhatsApp: ${payload.text}`, SYSTEM_USER_ID);
          }

          // Still update attribution if this is a Click-to-WhatsApp message
          if (payload.referral?.ctwa_clid) {
            await metaAttribution.upsertAttribution(openLead.id, {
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
          return;
        }
      }
      // ── End duplicate guard ───────────────────────────────────────────────

      // LeadService's createLead handles customer deduplication automatically (UNCHANGED)
      const lead = await leadService.createLead({
        phone: payload.phone,
        name: payload.name,
        source: 'WhatsApp',
      }, SYSTEM_USER_ID);

      // Attach the WhatsApp message text as a LeadNote on the newly created lead (UNCHANGED)
      if (payload.text) {
        await leadService.createLeadNote(lead.id, `WhatsApp: ${payload.text}`, SYSTEM_USER_ID);
      }

      // ── ADDITIVE: Store Meta Click-to-WhatsApp attribution if available ──
      // Only called if the message originated from a Meta ad.
      // Organic messages (payload.referral = null) are skipped gracefully.
      if (payload.referral?.ctwa_clid) {
        await metaAttribution.upsertAttribution(lead.id, {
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

      logger.info(`[WhatsAppAutomations] Lead evaluated/created for ${payload.phone}`);
    } catch (error: any) {
      logger.error(`[WhatsAppAutomations] Failed to process incoming WhatsApp message for lead: ${error.message}`);
    }
  });
};
