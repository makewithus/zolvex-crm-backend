import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { verifySignature, extractMessageContent, receiveWebhook } from '../src/controllers/whatsapp.controller';
import { receiveWebsiteLead } from '../src/controllers/webhook.controller';
import { handleWhatsAppMessageReceived } from '../src/automations/whatsappAutomations';
import { getPhoneLookupCandidates, normalizeToE164 } from '../src/utils/phone.util';
import { eventBus } from '../src/events/eventBus';

test('verifySignature validates raw Meta payload with escaped slashes and whitespace differences', () => {
  const secret = 'test_app_secret_123';
  process.env.META_APP_SECRET = secret;

  // Raw Meta payload has escaped forward slashes & formatting that JSON.stringify alters
  const rawString = '{"object":"whatsapp_business_account","entry":[{"changes":[{"value":{"referral":{"source_url":"https:\\/\\/fb.me\\/abc"}}}]}]}';
  const rawBuffer = Buffer.from(rawString, 'utf8');
  const parsedBody = JSON.parse(rawString);
  const validSig = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBuffer).digest('hex');

  const reqWithRaw: any = {
    headers: { 'x-hub-signature-256': validSig },
    body: parsedBody,
    rawBody: rawBuffer,
  };
  assert.equal(verifySignature(reqWithRaw), true);

  // Without rawBody, re-stringifying escaped URLs produces mismatch (demonstrating why rawBody fix matters)
  const reqWithoutRaw: any = {
    headers: { 'x-hub-signature-256': validSig },
    body: parsedBody,
  };
  assert.equal(verifySignature(reqWithoutRaw), false);

  // Invalid signature is rejected safely
  const badReq: any = {
    headers: { 'x-hub-signature-256': 'sha256=deadbeef' },
    body: parsedBody,
    rawBody: rawBuffer,
  };
  assert.equal(verifySignature(badReq), false);
});

test('extractMessageContent extracts all inquiry message types and skips reactions/system events', () => {
  assert.equal(extractMessageContent({ type: 'text', text: { body: 'Need AC service' } }), 'Need AC service');
  assert.equal(extractMessageContent({ type: 'image', image: { caption: 'Water leak' } }), '[Image] Water leak');
  assert.equal(extractMessageContent({ type: 'image', image: {} }), '[Image received]');
  assert.equal(extractMessageContent({ type: 'audio', audio: { voice: true } }), '[Voice message received]');
  assert.equal(extractMessageContent({ type: 'document', document: { filename: 'bill.pdf' } }), '[Document: bill.pdf]');
  assert.equal(
    extractMessageContent({ type: 'location', location: { name: 'Home', latitude: 19.07, longitude: 72.87 } }),
    '[Location shared: Home (19.07, 72.87)]'
  );
  assert.equal(
    extractMessageContent({ type: 'interactive', interactive: { button_reply: { title: 'Book Now' } } }),
    'Book Now'
  );
  assert.equal(extractMessageContent({ type: 'button', button: { text: 'Confirm' } }), 'Confirm');
  assert.equal(extractMessageContent({ type: 'sticker' }), '[Sticker received]');
  assert.equal(extractMessageContent({ type: 'reaction' }), null);
  assert.equal(extractMessageContent({ type: 'system' }), null);
});

test('getPhoneLookupCandidates and normalizeToE164 unify +91, 91, 0, and 10-digit formats', () => {
  const candidates = getPhoneLookupCandidates('+919876543210');
  assert.ok(candidates.includes('+919876543210'));
  assert.ok(candidates.includes('919876543210'));
  assert.ok(candidates.includes('9876543210'));
  assert.ok(candidates.includes('09876543210'));

  const from10 = getPhoneLookupCandidates('9876543210');
  assert.ok(from10.includes('+919876543210'));
  assert.ok(from10.includes('919876543210'));

  assert.equal(normalizeToE164('9876543210'), '+919876543210');
  assert.equal(normalizeToE164('+91 98765-43210'), '+919876543210');
});

test('receiveWebhook sequentially awaits MessageReceived before ConversationReceived', async () => {
  const secret = 'test_seq_secret';
  process.env.META_APP_SECRET = secret;

  const order: string[] = [];
  const msgListener = async () => {
    await new Promise(r => setTimeout(r, 25));
    order.push('MessageReceived');
  };
  const convListener = async () => {
    order.push('ConversationReceived');
  };

  eventBus.subscribe('WhatsApp.MessageReceived', msgListener);
  eventBus.subscribe('WhatsApp.ConversationReceived', convListener);

  const payload = {
    object: 'whatsapp_business_account',
    entry: [{
      changes: [{
        value: {
          metadata: { phone_number_id: '111' },
          contacts: [{ wa_id: '919876543210', profile: { name: 'Asha' } }],
          messages: [{
            from: '919876543210',
            id: 'wamid.seq.1',
            timestamp: '1727723900',
            type: 'image',
            image: { caption: 'Tank photo' },
          }],
        },
      }],
    }],
  };

  const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');
  const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

  let sentStatus = 0;
  const req: any = { headers: { 'x-hub-signature-256': sig }, body: payload, rawBody };
  const res: any = { sendStatus: (s: number) => { sentStatus = s; } };

  receiveWebhook(req, res);
  assert.equal(sentStatus, 200);

  // Wait for async IIFE to complete
  await new Promise(r => setTimeout(r, 60));
  assert.deepEqual(order, ['MessageReceived', 'ConversationReceived']);

  // Cleanup listeners on singleton eventBus
  (eventBus as any).emitter.removeAllListeners('WhatsApp.MessageReceived');
  (eventBus as any).emitter.removeAllListeners('WhatsApp.ConversationReceived');
});

test('handleWhatsAppMessageReceived preserves open-lead rule across phone formats and avoids overwriting real customer names', async () => {
  const notesCreated: any[] = [];
  const leadsCreated: any[] = [];
  const attributions: any[] = [];
  const linkedThreads: any[] = [];

  // Case 1: Existing 10-digit customer has an open lead -> attaches note, skips new lead
  const mockDbOpen: any = {
    customer: {
      findMany: async () => [{ id: 'cust-1', phone: '9876543210', name: 'Rahul Sharma' }],
    },
    lead: {
      findFirst: async () => ({ id: 'lead-open', customer_id: 'cust-1', status: 'Contacted' }),
    },
  };

  await handleWhatsAppMessageReceived(
    {
      phone: '+919876543210',
      name: '',
      text: '[Image] AC leaking',
      referral: { ctwa_clid: 'ctwa_123', source_id: 'ad_1' },
    },
    {
      prismaClient: mockDbOpen,
      getSystemUserId: async () => 'sys-user-1',
      leadSvc: {
        createLead: async (d: any) => { leadsCreated.push(d); return { id: 'new', customer_id: 'cust-1' }; },
        createLeadNote: async (id: string, txt: string, u: string) => { notesCreated.push({ id, txt, u }); },
      } as any,
      attributionSvc: {
        upsertAttribution: async (id: string, data: any) => { attributions.push({ id, data }); },
      } as any,
      waSvc: {
        linkCustomerToThreads: async (phone: string, cid: string) => { linkedThreads.push({ phone, cid }); },
      } as any,
    }
  );

  assert.equal(leadsCreated.length, 0);
  assert.equal(notesCreated.length, 1);
  assert.equal(notesCreated[0].id, 'lead-open');
  assert.equal(attributions.length, 1);
  assert.deepEqual(linkedThreads[0], { phone: '+919876543210', cid: 'cust-1' });

  // Case 2: Existing customer (with real name) whose previous lead is Booked -> creates new Lead using canonical phone & undefined name (does not overwrite Rahul Sharma)
  const mockDbBooked: any = {
    customer: {
      findMany: async () => [{ id: 'cust-1', phone: '9876543210', name: 'Rahul Sharma' }],
    },
    lead: {
      findFirst: async () => null, // no open lead
    },
  };

  await handleWhatsAppMessageReceived(
    {
      phone: '+919876543210',
      name: '',
      text: 'Book second service',
    },
    {
      prismaClient: mockDbBooked,
      getSystemUserId: async () => 'sys-user-1',
      leadSvc: {
        createLead: async (d: any) => { leadsCreated.push(d); return { id: 'lead-new', customer_id: 'cust-1' }; },
        createLeadNote: async (id: string, txt: string, u: string) => { notesCreated.push({ id, txt, u }); },
      } as any,
      attributionSvc: { upsertAttribution: async () => {} } as any,
      waSvc: {
        linkCustomerToThreads: async (phone: string, cid: string) => { linkedThreads.push({ phone, cid }); },
      } as any,
    }
  );

  assert.equal(leadsCreated.length, 1);
  assert.equal(leadsCreated[0].phone, '9876543210');
  assert.equal(leadsCreated[0].name, undefined);
  assert.equal(leadsCreated[0].source, 'WhatsApp');
});

test('receiveWebsiteLead rejects mismatched secret lengths safely without throwing RangeError', async () => {
  process.env.WEBSITE_WEBHOOK_ENABLED = 'true';
  process.env.WEBSITE_WEBHOOK_SECRET = 'expected-long-secret-value';

  let statusCode = 0;
  let jsonBody: any = null;
  const req: any = {
    headers: { 'x-webhook-secret': 'short' },
    body: { phone: '9876543210', name: 'Test' },
  };
  const res: any = {
    status: (code: number) => {
      statusCode = code;
      return { json: (body: any) => { jsonBody = body; } };
    },
  };

  await receiveWebsiteLead(req, res);
  assert.equal(statusCode, 200);
  assert.deepEqual(jsonBody, { received: true });
});
