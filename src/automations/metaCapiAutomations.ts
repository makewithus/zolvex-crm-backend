import { eventBus } from '../events/eventBus';
import { logger } from '../utils/logger';
import { PrismaClient } from '@prisma/client';
import * as metaAttribution from '../services/metaAttribution.service';
import * as metaCapi from '../services/metaCapi.service';

const prisma = new PrismaClient();

/**
 * Meta CAPI Automations
 *
 * Subscribes to existing CRM lifecycle events and fires conversion events to Meta.
 *
 * Events handled:
 *   Lead.Created        → Meta "Lead" event
 *   Booking.Created     → Meta "InitiateCheckout" event
 *   Job.Completed       → Meta "Purchase" event (via Invoice final_amount)
 *   Payment.Received    → Meta "Purchase" event (optional: can track partial payments)
 *
 * CRITICAL SAFETY RULES:
 *   1. Every handler is wrapped in try/catch — NEVER throws into existing automations.
 *   2. Attribution lookup returning null is NOT an error — organic leads have no attribution.
 *   3. metaCapi.queueAndSendCapiEvent() is itself fire-and-forget safe.
 *   4. No CRM transaction is modified or blocked by these handlers.
 *   5. All new — zero modification to existing automation handlers.
 */
export const registerMetaCapiAutomations = () => {
  logger.info('[Automations] Registering Meta CAPI Automations...');

  // ─────────────────────────────────────────────────────────────────────────
  // EVENT 1: Lead Created → Meta "Lead" conversion event
  // ─────────────────────────────────────────────────────────────────────────
  eventBus.subscribe('Lead.Created', async (payload: { lead_id: string }) => {
    try {
      const attribution = await metaAttribution.getAttributionByLeadId(payload.lead_id);

      // If no attribution, this is an organic lead — skip silently, not an error
      if (!attribution?.ctwa_clid) return;

      const lead = await prisma.lead.findUnique({
        where: { id: payload.lead_id },
        select: { phone: true }
      });

      await metaCapi.queueAndSendCapiEvent({
        event_name:     'Lead',
        event_id:       `Lead:${payload.lead_id}`,
        reference_type: 'lead',
        reference_id:   payload.lead_id,
        ctwa_clid:      attribution.ctwa_clid,
        lead_id:        payload.lead_id,
        customer_phone: lead?.phone ?? null,
      });
    } catch (err: any) {
      logger.error(`[MetaCapiAutomations] Lead.Created handler error: ${err.message}`);
    }
  });

  // ─────────────────────────────────────────────────────────────────────────
  // EVENT 2: Booking Created → Meta "InitiateCheckout" conversion event
  // ─────────────────────────────────────────────────────────────────────────
  eventBus.subscribe('Booking.Created', async (payload: { booking_id: string }) => {
    try {
      const attribution = await metaAttribution.getAttributionByBookingId(payload.booking_id);
      if (!attribution?.ctwa_clid) return; // No CTWA attribution — organic booking

      const booking = await prisma.booking.findUnique({
        where: { id: payload.booking_id },
        select: { customer_phone: true, lead_id: true, final_amount: true }
      });

      await metaCapi.queueAndSendCapiEvent({
        event_name:     'InitiateCheckout',
        event_id:       `InitiateCheckout:${payload.booking_id}`,
        reference_type: 'booking',
        reference_id:   payload.booking_id,
        ctwa_clid:      attribution.ctwa_clid,
        lead_id:        booking?.lead_id ?? null,
        value:          booking?.final_amount ? Number(booking.final_amount) : null,
        currency:       'INR',
        customer_phone: booking?.customer_phone ?? null,
      });
    } catch (err: any) {
      logger.error(`[MetaCapiAutomations] Booking.Created handler error: ${err.message}`);
    }
  });

  // ─────────────────────────────────────────────────────────────────────────
  // EVENT 3: Job Completed → Meta "Purchase" conversion event
  // The Purchase event uses the invoice final_amount as conversion value.
  // ─────────────────────────────────────────────────────────────────────────
  eventBus.subscribe('Job.Completed', async (payload: { job_id: string }) => {
    try {
      // Trace: Job → Booking → Invoice
      const job = await prisma.job.findUnique({
        where: { id: payload.job_id },
        select: { booking_id: true }
      });
      if (!job?.booking_id) return;

      const attribution = await metaAttribution.getAttributionByBookingId(job.booking_id);
      if (!attribution?.ctwa_clid) return;

      // Find the invoice associated with this booking
      const invoice = await prisma.invoice.findUnique({
        where: { booking_id: job.booking_id },
        select: { id: true, final_amount: true, customer_phone: true }
      });

      if (!invoice) {
        // Invoice not yet created — skip (will be handled by Payment.Received if needed)
        logger.info(`[MetaCapiAutomations] No invoice yet for booking ${job.booking_id} — skipping Purchase event.`);
        return;
      }

      // Get the lead_id from booking for attribution chain
      const booking = await prisma.booking.findUnique({
        where: { id: job.booking_id },
        select: { lead_id: true }
      });

      await metaCapi.queueAndSendCapiEvent({
        event_name:     'Purchase',
        event_id:       `Purchase:${invoice.id}`,
        reference_type: 'invoice',
        reference_id:   invoice.id,
        ctwa_clid:      attribution.ctwa_clid,
        lead_id:        booking?.lead_id ?? null,
        value:          Number(invoice.final_amount),
        currency:       'INR',
        customer_phone: invoice.customer_phone ?? null,
      });
    } catch (err: any) {
      logger.error(`[MetaCapiAutomations] Job.Completed handler error: ${err.message}`);
    }
  });

  // ─────────────────────────────────────────────────────────────────────────
  // EVENT 4: Payment.Received → Meta "Purchase" fallback
  //
  // WHY THIS EXISTS:
  //   In AUTO invoice mode: Job.Completed fires and the invoice already exists in DB.
  //   The Job.Completed handler sends the Purchase event at that point.
  //   In MANUAL invoice mode: Finance staff create the invoice later. Job.Completed
  //   finds no invoice and skips. This handler catches those cases.
  //
  // IDEMPOTENCY GUARANTEE:
  //   Both handlers use event_id = `Purchase:{invoice.id}`.
  //   queueAndSendCapiEvent() checks for an existing SENT record before sending.
  //   If Job.Completed already sent the event → Payment.Received finds SENT → skips.
  //   No duplicate conversions are possible regardless of which handler fires first.
  // ─────────────────────────────────────────────────────────────────────────
  eventBus.subscribe('Payment.Received', async (payload: { payment_id: string }) => {
    try {
      // Trace: Payment → Invoice → Booking → LeadAttribution
      const payment = await prisma.payment.findUnique({
        where: { id: payload.payment_id },
        select: { invoice_id: true }
      });
      if (!payment?.invoice_id) return;

      const attribution = await metaAttribution.getAttributionByInvoiceId(payment.invoice_id);
      if (!attribution?.ctwa_clid) return; // Organic lead — no CTWA attribution

      const invoice = await prisma.invoice.findUnique({
        where: { id: payment.invoice_id },
        select: { id: true, final_amount: true, customer_phone: true, booking_id: true }
      });
      if (!invoice) return;

      const booking = await prisma.booking.findUnique({
        where: { id: invoice.booking_id ?? '' },
        select: { lead_id: true }
      });

      // event_id is identical to the Job.Completed handler's key → guaranteed idempotent
      await metaCapi.queueAndSendCapiEvent({
        event_name:     'Purchase',
        event_id:       `Purchase:${invoice.id}`,   // Same key — deduplicates against Job.Completed
        reference_type: 'invoice',
        reference_id:   invoice.id,
        ctwa_clid:      attribution.ctwa_clid,
        lead_id:        booking?.lead_id ?? null,
        value:          Number(invoice.final_amount),
        currency:       'INR',
        customer_phone: invoice.customer_phone ?? null,
      });
    } catch (err: any) {
      logger.error(`[MetaCapiAutomations] Payment.Received handler error: ${err.message}`);
    }
  });

  logger.info('[Automations] Meta CAPI Automations registered.');
};
