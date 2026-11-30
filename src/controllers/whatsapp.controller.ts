import { Request, Response } from 'express';
import * as crypto from 'crypto';
import { eventBus } from '../events/eventBus';
import { logger } from '../utils/logger';

/**
 * Verify Webhook (GET)
 * Meta challenges this endpoint during setup.
 */
export const verifyWebhook = (req: Request, res: Response) => {
  const verifyToken = process.env.META_VERIFY_TOKEN;
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === verifyToken) {
    logger.info('[WhatsAppWebhook] Webhook verified successfully.');
    res.status(200).send(challenge);
  } else {
    logger.warn('[WhatsAppWebhook] Webhook verification failed.');
    res.sendStatus(403);
  }
};

/**
 * Helper to verify Meta's webhook signature (HMAC-SHA256).
 * Prefers the raw unparsed request buffer captured by express.json({ verify }),
 * falling back to JSON.stringify(req.body) only if rawBody is unavailable (e.g. unit tests).
 */
export const verifySignature = (req: Request): boolean => {
  const signature = req.headers['x-hub-signature-256'] as string;
  if (!signature) return false;

  const secret = process.env.META_APP_SECRET;
  if (!secret) {
    logger.warn('[WhatsAppWebhook] META_APP_SECRET is not configured.');
    return false;
  }

  const rawBody: Buffer | undefined = (req as any).rawBody;
  const payload: Buffer | string = Buffer.isBuffer(rawBody)
    ? rawBody
    : JSON.stringify(req.body ?? {});

  const hmac = crypto.createHmac('sha256', secret);
  const digest = Buffer.from('sha256=' + hmac.update(payload).digest('hex'), 'utf8');
  const checksum = Buffer.from(signature, 'utf8');

  if (digest.length !== checksum.length) return false;
  return crypto.timingSafeEqual(digest, checksum);
};

/**
 * Extracts a human-readable message string across Meta WhatsApp Cloud API message types.
 * Returns null for non-inquiry control events (reactions, system notices, unsupported).
 */
export const extractMessageContent = (message: any): string | null => {
  if (!message || !message.type) return null;

  switch (message.type) {
    case 'text':
      return message.text?.body ?? '';
    case 'image':
      return message.image?.caption ? `[Image] ${message.image.caption}` : '[Image received]';
    case 'video':
      return message.video?.caption ? `[Video] ${message.video.caption}` : '[Video received]';
    case 'audio':
      return message.audio?.voice ? '[Voice message received]' : '[Audio received]';
    case 'document': {
      const filename = message.document?.filename || 'file';
      return message.document?.caption
        ? `[Document: ${filename}] ${message.document.caption}`
        : `[Document: ${filename}]`;
    }
    case 'location': {
      const details = [message.location?.name, message.location?.address].filter(Boolean).join(' - ');
      const coords =
        message.location?.latitude != null && message.location?.longitude != null
          ? ` (${message.location.latitude}, ${message.location.longitude})`
          : '';
      return `[Location shared${details ? `: ${details}` : ''}${coords}]`;
    }
    case 'interactive':
      return (
        message.interactive?.button_reply?.title ||
        message.interactive?.list_reply?.title ||
        '[Interactive reply]'
      );
    case 'button':
      return message.button?.text || '[Button reply]';
    case 'contacts': {
      const contactName = message.contacts?.[0]?.name?.formatted_name;
      return contactName ? `[Contact shared: ${contactName}]` : '[Contact shared]';
    }
    case 'sticker':
      return '[Sticker received]';
    case 'reaction':
    case 'system':
    case 'unsupported':
      return null;
    default:
      return `[${message.type} message received]`;
  }
};

/**
 * Receive Webhook (POST)
 * Receives messages and statuses from Meta.
 */
export const receiveWebhook = (req: Request, res: Response) => {
  // Always respond with 200 OK immediately to acknowledge receipt to Meta
  res.sendStatus(200);

  try {
    if (!verifySignature(req)) {
      logger.warn('[WhatsAppWebhook] Invalid signature. Ignoring payload.');
      return; // SECURITY: Do not process payloads that fail HMAC-SHA256 verification
    }

    const body = req.body;
    if (body?.object === 'whatsapp_business_account') {
      void (async () => {
        try {
          for (const entry of body.entry ?? []) {
            for (const change of entry.changes ?? []) {
              const value = change.value;
              if (value && value.messages && value.messages.length > 0) {
                for (const message of value.messages) {
                  const text = extractMessageContent(message);
                  if (text === null) {
                    logger.info(`[WhatsAppWebhook] Skipping non-inquiry event type=${message?.type}`);
                    continue;
                  }

                  const contact = value.contacts?.find((c: any) => c.wa_id === message.from);
                  const name = contact?.profile?.name?.trim() || '';
                  const rawFrom = String(message.from || '').trim();
                  if (!rawFrom) continue;
                  const phone = rawFrom.startsWith('+') ? rawFrom : `+${rawFrom}`; // Meta sends it without '+'

                  // --- ADDITIVE: Extract Meta Click-to-WhatsApp referral data ---
                  // Present only when the user arrived from a Meta Click-to-WhatsApp ad.
                  // Organic messages will have referral = undefined (handled gracefully downstream).
                  const referral = message.referral ?? null;
                  const wa_phone_number_id = value.metadata?.phone_number_id ?? null;
                  const first_message_at = message.timestamp
                    ? new Date(parseInt(message.timestamp, 10) * 1000)
                    : new Date();
                  // --- END ADDITIVE ---

                  logger.info(`[WhatsAppWebhook] Received ${message.type} message from ${phone}`);
                  // Await lead/customer resolution BEFORE storing conversation thread to avoid customer_id: null race
                  await eventBus.publishAsync('WhatsApp.MessageReceived', {
                    phone,
                    name,
                    text,
                    // Pass referral data alongside existing fields — additive only
                    referral,
                    wa_phone_number_id,
                    first_message_at,
                    first_wamid: message.id,
                  });
                  // ADDITIVE: Triggers conversation storage automation
                  await eventBus.publishAsync('WhatsApp.ConversationReceived', {
                    phone,
                    name: name || 'WhatsApp User',
                    text,
                    meta_message_id: message.id,
                  });
                }
              }

              // ADDITIVE: Handle delivery/read status updates from Meta
              // Fully isolated — does not affect lead creation or any existing automation
              if (value && value.statuses && value.statuses.length > 0) {
                for (const status of value.statuses) {
                  await eventBus.publishAsync('WhatsApp.StatusUpdate', {
                    meta_message_id: status.id,
                    status: status.status
                  });
                }
              }
            }
          }
        } catch (asyncErr: any) {
          logger.error(`[WhatsAppWebhook] Async webhook processing error: ${asyncErr.message}`);
        }
      })();
    }
  } catch (error: any) {
    logger.error(`[WhatsAppWebhook] Error processing webhook: ${error.message}`);
  }
};
