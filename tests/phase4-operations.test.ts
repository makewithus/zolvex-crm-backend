import test from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';

type MockHandlerMap = Record<string, any>;
let currentPrismaMock: MockHandlerMap = {};

const createModelProxy = (modelName: string) =>
  new Proxy(
    {},
    {
      get(_target, methodName: string) {
        return async (...args: any[]) => {
          const modelMock = currentPrismaMock[modelName];
          if (modelMock && typeof modelMock[methodName] === 'function') {
            return modelMock[methodName](...args);
          }
          if (methodName === 'count') return 0;
          if (methodName === 'findMany' || methodName === 'groupBy') return [];
          if (methodName === 'aggregate') return { _sum: {}, _count: { id: 0 } };
          return null;
        };
      },
    }
  );

const prismaProxy: any = new Proxy(
  {},
  {
    get(_target, prop: string) {
      if (prop === '$transaction') {
        return async (fnOrArray: any) => {
          if (typeof fnOrArray === 'function') return fnOrArray(prismaProxy);
          return Promise.all(fnOrArray);
        };
      }
      if (prop === '$disconnect' || prop === '$connect') return async () => undefined;
      return createModelProxy(prop);
    },
  }
);

const originalLoad = (Module as any)._load;
(Module as any)._load = function patchedLoad(request: string, parent: any, isMain: boolean) {
  if (request === '@prisma/client') {
    const actual = originalLoad.apply(this, arguments);
    return {
      ...actual,
      PrismaClient: function MockPrismaClient() {
        return prismaProxy;
      },
    };
  }
  if (request === '@aws-sdk/client-s3') {
    const actual = originalLoad.apply(this, arguments);
    return {
      ...actual,
      S3Client: function MockS3Client() {
        return { send: async () => ({}) };
      },
    };
  }
  return originalLoad.apply(this, arguments);
};

const expenseController = require('../src/controllers/expense.controller');
const reportService = require('../src/services/report.service');
const bookingService = require('../src/services/booking.service');
const { getBookingsSchema } = require('../src/validations/booking.validation');
const jobService = require('../src/services/job.service');
const jobController = require('../src/controllers/job.controller');
const availabilityService = require('../src/services/technician-availability.service');
const invoicePdfService = require('../src/services/invoicePdf.service');

test('expenseController.uploadReceipt returns success payload with expense and message instead of delete message', async () => {
  currentPrismaMock = {
    expense: {
      update: async ({ where, data }: any) => ({ id: where.id, receipt_url: data.receipt_url }),
    },
  };

  let jsonBody: any = null;
  const req: any = {
    params: { id: 'exp-1' },
    file: { buffer: Buffer.from('abc'), originalname: 'bill.jpg', mimetype: 'image/jpeg' },
  };
  const res: any = {
    json(payload: any) {
      jsonBody = payload;
    },
  };

  await expenseController.uploadReceipt(req, res, (err: any) => {
    if (err) throw err;
  });

  assert.equal(jsonBody.success, true);
  assert.equal(jsonBody.message, 'Receipt uploaded successfully');
  assert.equal(jsonBody.data.id, 'exp-1');
});

test('reportService applies service_id filter consistently across revenue, outstanding, collections, and GST summaries', async () => {
  const seenInvoiceWheres: any[] = [];
  let seenPaymentWhere: any = null;

  currentPrismaMock = {
    booking: {
      findMany: async () => [{ id: 'bkg-svc-1' }, { id: 'bkg-svc-2' }],
    },
    invoice: {
      aggregate: async ({ where }: any) => {
        seenInvoiceWheres.push(where);
        return { _sum: { final_amount: 500, total_tax_amount: 90, base_amount: 410, balance_due: 200, cgst_amount: 45, sgst_amount: 45, igst_amount: 0 }, _count: { id: 2 } };
      },
    },
    payment: {
      aggregate: async ({ where }: any) => {
        seenPaymentWhere = where;
        return { _sum: { amount: 300 }, _count: { id: 1 } };
      },
    },
  };

  const filters = { service_id: 'svc-ac', city_id: 'city-1' };
  await reportService.getRevenueSummary(filters);
  await reportService.getOutstandingSummary(filters);
  await reportService.getCollectionsSummary(filters);
  await reportService.getGSTSummary(filters);

  assert.equal(seenInvoiceWheres.length, 3);
  for (const w of seenInvoiceWheres) {
    assert.deepEqual(w.booking_id, { in: ['bkg-svc-1', 'bkg-svc-2'] });
  }
  assert.deepEqual(seenPaymentWhere.invoice.booking_id, { in: ['bkg-svc-1', 'bkg-svc-2'] });
});

test('booking validation and service avoid skip=NaN, upsert booking sequences, and use IST calendar-day bounds', async () => {
  const parsed = getBookingsSchema.parse({ query: {} });
  assert.equal(parsed.query.page, 1);
  assert.equal(parsed.query.limit, 10);

  let seenSkip: number | undefined;
  let seenTake: number | undefined;
  let upserted = false;
  let dupDateWindow: any = null;

  currentPrismaMock = {
    booking: {
      findMany: async ({ skip, take }: any) => {
        seenSkip = skip;
        seenTake = take;
        return [];
      },
      count: async () => 0,
      findFirst: async ({ where }: any) => {
        dupDateWindow = where.scheduled_date;
        return null;
      },
      create: async ({ data }: any) => ({ id: 'bkg-1', ...data }),
    },
    bookingHistory: { create: async () => ({}) },
    customer: { findUnique: async () => ({ id: 'cust-1', name: 'Test', phone: '+919876543210' }) },
    service: { findUnique: async () => ({ id: 'svc-1', name: 'Cleaning' }) },
    city: { findUnique: async () => ({ id: 'city-1', state: 'Maharashtra' }) },
    pricingRule: { findUnique: async () => ({ id: 'pr-1', service_id: 'svc-1', city_id: 'city-1', base_price: 1000, cgst_percent: 9, sgst_percent: 9, igst_percent: 0 }) },
    systemSetting: { findUnique: async () => ({ value: 'Maharashtra' }) },
    bookingSequence: {
      upsert: async () => {
        upserted = true;
        return { id: 1, value: 42 };
      },
    },
  };

  const listResult = await bookingService.getBookings({});
  assert.equal(seenSkip, 0);
  assert.equal(seenTake, 10);
  assert.equal(listResult.page, 1);
  assert.equal(listResult.limit, 10);

  // 02:30Z = 08:00 IST on 2026-11-30 -> IST day starts 2026-11-29T18:30:00.000Z
  const created = await bookingService.createBooking(
    {
      customer_id: 'cust-1',
      city_id: 'city-1',
      service_id: 'svc-1',
      pricing_rule_id: 'pr-1',
      scheduled_date: '2026-11-30T02:30:00.000Z',
      address_line_1: 'Line 1',
      city_name: 'Mumbai',
      postal_code: '400001',
      country: 'India',
    },
    'user-1'
  );
  assert.equal(upserted, true);
  assert.equal(created.booking_id, 'BKG-000042');
  assert.equal(dupDateWindow.gte.toISOString(), '2026-11-29T18:30:00.000Z');
  assert.equal(dupDateWindow.lt.toISOString(), '2026-11-30T18:30:00.000Z');
});

test('transitionJobStatus populates Booking lifecycle timestamps and uploadJobPhotos supports Inspection category', async () => {
  const bookingUpdates: any[] = [];
  let currentJobStatus = 'Assigned';
  let currentBookingStatus = 'Assigned';

  currentPrismaMock = {
    job: {
      findUnique: async () => ({
        id: 'job-1',
        status: currentJobStatus,
        booking_id: 'bkg-1',
        booking: { id: 'bkg-1', status: currentBookingStatus, started_at: null },
      }),
      update: async ({ data }: any) => {
        currentJobStatus = data.status;
        return { id: 'job-1', booking_id: 'bkg-1', ...data };
      },
    },
    jobMedia: {
      count: async () => 3,
      create: async ({ data }: any) => data,
      createMany: async () => ({ count: 1 }),
    },
    jobHistory: { create: async () => ({}) },
    booking: {
      findUnique: async () => ({
        id: 'bkg-1',
        city_id: 'city-1',
        service_id: 'svc-1',
        customer_name: 'Rohan',
        customer_phone: '+919876543210',
        address_line_1: 'Line 1',
        city_name: 'Mumbai',
        service_name: 'Cleaning',
        base_price: 1000,
        discount: 0,
        tax: 180,
        final_amount: 1180,
        cgst_percent: 9,
        cgst_amount: 90,
        sgst_percent: 9,
        sgst_amount: 90,
        igst_percent: 0,
        igst_amount: 0,
        job: { id: 'job-1', status: 'Completed', assigned_user_id: 'tech-1' },
        service: { name: 'Cleaning' },
        customer: { name: 'Rohan', phone: '+919876543210' },
      }),
      update: async ({ data }: any) => {
        currentBookingStatus = data.status;
        bookingUpdates.push(data);
        return data;
      },
    },
    bookingHistory: { create: async () => ({}) },
    invoice: {
      findUnique: async () => null,
      findFirst: async () => null,
      create: async ({ data }: any) => ({ id: 'inv-auto-1', ...data }),
    },
    invoiceSequence: {
      findFirst: async () => ({ id: 1, value: 10 }),
      update: async () => ({ id: 1, value: 11 }),
    },
    invoiceHistory: { create: async () => ({}) },
  };

  // Started -> Booking InProgress with started_at
  currentJobStatus = 'Arrived';
  await jobService.transitionJobStatus('job-1', 'Started', 'tech-1', 'Field Staff', '127.0.0.1');
  assert.equal(bookingUpdates[0].status, 'InProgress');
  assert.ok(bookingUpdates[0].started_at instanceof Date);

  // Completed -> Booking Completed with completed_at
  await jobService.transitionJobStatus('job-1', 'Completed', 'tech-1', 'Field Staff', '127.0.0.1', {
    completionNotes: 'Done cleaning',
  });
  assert.equal(bookingUpdates[1].status, 'Completed');
  assert.ok(bookingUpdates[1].completed_at instanceof Date);

  // Verify uploadJobPhotos keeps 'Inspection' rather than downgrading to 'Other'
  const mediaSvc = require('../src/services/media.service');
  const origUpload = mediaSvc.uploadJobMedia;
  currentPrismaMock.job.findUnique = async () => ({ id: 'job-1' });
  const req: any = {
    user: { id: 'tech-1' },
    params: { id: 'job-1' },
    body: { category: 'Inspection' },
    files: [{ originalname: 'insp.jpg', mimetype: 'image/jpeg', buffer: Buffer.from('img') }],
  };
  let photoRes: any = null;
  await jobController.uploadJobPhotos(req, {
    status() { return this; },
    json(b: any) { photoRes = b; },
  } as any);
  assert.ok(origUpload);
  assert.equal(photoRes?.data?.[0]?.category, 'Inspection');
});

test('checkAvailability checks IST business-hour minutes and enforces daily_job_limit against live jobs', async () => {
  // 14:00Z = 19:30 IST, duration 30m -> ends 14:30Z = 20:00 IST (within 08:00–20:00 IST)
  currentPrismaMock = {
    user: { findUnique: async () => ({ id: 'tech-1', is_active: true, city_id: 'city-1', role: { name: 'Field Staff' } }) },
    job: {
      findMany: async () => [],
      count: async () => 1,
    },
    staffAvailability: {
      findFirst: async () => ({ is_available: true, daily_job_limit: 2, jobs_assigned: 0 }),
    },
  };

  const ok = await availabilityService.checkAvailability('tech-1', 'city-1', new Date('2026-11-30T14:00:00.000Z'), 30);
  assert.equal(ok.available, true);

  // 19:45 IST + 30m = 20:15 IST -> outside business hours
  const tooLate = await availabilityService.checkAvailability('tech-1', 'city-1', new Date('2026-11-30T14:15:00.000Z'), 30);
  assert.equal(tooLate.available, false);
  assert.match(tooLate.reason, /business hours/);

  // Daily job limit reached via live active jobs even if cached jobs_assigned == 0
  currentPrismaMock.job.count = async () => 2;
  const limitHit = await availabilityService.checkAvailability('tech-1', 'city-1', new Date('2026-11-30T05:00:00.000Z'), 60);
  assert.equal(limitHit.available, false);
  assert.match(limitHit.reason, /daily job limit/);
});

test('invoicePdfService renders IGST and discount lines without error', async () => {
  currentPrismaMock = {
    invoice: {
      findUnique: async () => ({
        id: 'inv-1',
        invoice_number: 'INV-2611-0001',
        booking_id: 'bkg-1',
        status: 'Issued',
        issue_date: new Date('2026-11-30T00:00:00Z'),
        due_date: new Date('2026-12-07T00:00:00Z'),
        customer_name: 'Rohan',
        customer_phone: '+919876543210',
        billing_address: 'Pune',
        base_amount: 1000,
        discount_amount: 100,
        cgst_percent: 0,
        cgst_amount: 0,
        sgst_percent: 0,
        sgst_amount: 0,
        igst_percent: 18,
        igst_amount: 180,
        final_amount: 1080,
        balance_due: 1080,
        items: [{ service_name: 'Tank Clean', quantity: 1, unit_price: 1000, line_total: 1000 }],
      }),
    },
    booking: { findUnique: async () => ({ booking_id: 'BKG-000001' }) },
    systemSetting: { findMany: async () => [] },
  };

  // Capture text drawn into PDFKit by spying on PDFDocument.prototype.text
  const PDFDocument = require('pdfkit');
  const origText = PDFDocument.prototype.text;
  const drawnTexts: string[] = [];
  PDFDocument.prototype.text = function (txt: any, ...rest: any[]) {
    drawnTexts.push(String(txt));
    return origText.call(this, txt, ...rest);
  };

  try {
    // R2 is not configured in unit test, so R2 upload throws/returns null after PDF generation
    await invoicePdfService.generateAndUploadInvoicePdf('inv-1');
  } finally {
    PDFDocument.prototype.text = origText;
  }

  assert.ok(drawnTexts.some(t => t.includes('IGST (18%):')));
  assert.ok(drawnTexts.some(t => t.includes('Discount:')));
});
