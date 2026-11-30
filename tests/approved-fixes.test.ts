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
  return originalLoad.apply(this, arguments);
};

const bookingController = require('../src/controllers/booking.controller');
const dispatchService = require('../src/services/dispatch.service');

const createMockRes = () => {
  const state: { statusCode: number; body: any } = { statusCode: 200, body: null };
  const res: any = {
    status(code: number) {
      state.statusCode = code;
      return this;
    },
    json(payload: any) {
      state.body = payload;
      return this;
    },
  };
  return { res, state };
};

const baseConversionBody = () => ({
  pricing_rule_id: 'rule-1',
  scheduled_date: '2026-12-05T06:30:00.000Z',
  slot: '12:00',
  address_line_1: '221B Baker Street',
  city_name: 'Mumbai',
  postal_code: '400001',
  country: 'India',
  notes: 'Call on arrival',
});

const buildLeadConvertMocks = (leadOverrides: Record<string, any> = {}, ruleOverrides: Record<string, any> = {}) => {
  const createdBookings: any[] = [];
  const leadUpdates: any[] = [];
  const leadHistories: any[] = [];

  currentPrismaMock = {
    systemSetting: {
      findUnique: async () => ({ key: 'company_registered_state', value: 'Maharashtra' }),
    },
    lead: {
      findUnique: async () => ({
        id: 'lead-1',
        status: 'Qualified',
        city_id: 'city-mum',
        service_id: 'svc-ac',
        customer_id: 'cust-1',
        customer: { id: 'cust-1', name: 'Asha', phone: '+919876543210' },
        city: { id: 'city-mum', name: 'Mumbai', state: 'Maharashtra' },
        service: { id: 'svc-ac', name: 'AC Deep Clean' },
        ...leadOverrides,
      }),
      update: async (args: any) => {
        leadUpdates.push(args);
        return { id: args.where.id, ...args.data };
      },
    },
    booking: {
      findUnique: async () => null,
      findFirst: async () => null,
      create: async ({ data }: any) => {
        const record = { id: 'bkg-new-1', ...data };
        createdBookings.push(record);
        return record;
      },
    },
    pricingRule: {
      findUnique: async () => ({
        id: 'rule-1',
        service_id: 'svc-ac',
        city_id: 'city-mum',
        base_price: 1000,
        cgst_percent: 9,
        sgst_percent: 9,
        igst_percent: 18,
        ...ruleOverrides,
      }),
    },
    bookingSequence: {
      upsert: async () => ({ id: 1, value: 42 }),
    },
    leadHistory: {
      create: async (args: any) => {
        leadHistories.push(args);
        return args;
      },
    },
  };

  return { createdBookings, leadUpdates, leadHistories };
};

test('FIX 1.1 & 1.6: City Manager converts own-city lead with intact pricing, GST, transaction, and lead transition', async () => {
  const { createdBookings, leadUpdates, leadHistories } = buildLeadConvertMocks();
  const { res, state } = createMockRes();

  await bookingController.convertLeadToBooking(
    {
      user: { id: 'cm-mum', role: 'City Manager', cityId: 'city-mum' },
      params: { leadId: 'lead-1' },
      body: baseConversionBody(),
    },
    res
  );

  assert.equal(state.statusCode, 201);
  assert.equal(createdBookings.length, 1);
  assert.equal(createdBookings[0].booking_id, 'BKG-000042');
  assert.equal(createdBookings[0].city_id, 'city-mum');
  assert.equal(createdBookings[0].base_price, 1000);
  assert.equal(createdBookings[0].cgst_amount, 90);
  assert.equal(createdBookings[0].sgst_amount, 90);
  assert.equal(createdBookings[0].igst_amount, 0);
  assert.equal(createdBookings[0].tax, 180);
  assert.equal(createdBookings[0].final_amount, 1180);
  assert.equal(leadUpdates[0].data.status, 'Booked');
  assert.equal(leadHistories[0].data.from_stage, 'Qualified');
  assert.equal(leadHistories[0].data.to_stage, 'Booked');
});

test('FIX 1.2: City Manager attempting to convert a lead in another city is rejected with 403 and writes nothing', async () => {
  const { createdBookings, leadUpdates } = buildLeadConvertMocks(
    { city_id: 'city-del', city: { id: 'city-del', name: 'Delhi', state: 'Delhi' } },
    { city_id: 'city-del' }
  );

  await assert.rejects(
    () =>
      bookingController.convertLeadToBooking(
        {
          user: { id: 'cm-mum', role: 'City Manager', cityId: 'city-mum' },
          params: { leadId: 'lead-1' },
          body: baseConversionBody(),
        },
        createMockRes().res
      ),
    (err: any) => err.statusCode === 403
  );

  assert.equal(createdBookings.length, 0);
  assert.equal(leadUpdates.length, 0);
});

test('FIX 1.3: City Manager converting a lead with null city_id preserves existing 400 validation response', async () => {
  const { createdBookings } = buildLeadConvertMocks({ city_id: null, city: null });

  await assert.rejects(
    () =>
      bookingController.convertLeadToBooking(
        {
          user: { id: 'cm-mum', role: 'City Manager', cityId: 'city-mum' },
          params: { leadId: 'lead-1' },
          body: baseConversionBody(),
        },
        createMockRes().res
      ),
    (err: any) => err.statusCode === 400 && /assign a City/i.test(err.message)
  );

  assert.equal(createdBookings.length, 0);
});

test('FIX 1.4: Super Admin converts any city lead seamlessly (with inter-state IGST preserved)', async () => {
  const { createdBookings, leadUpdates } = buildLeadConvertMocks(
    { city_id: 'city-del', city: { id: 'city-del', name: 'Delhi', state: 'Delhi' } },
    { city_id: 'city-del' }
  );
  const { res, state } = createMockRes();

  await bookingController.convertLeadToBooking(
    {
      user: { id: 'admin-1', role: 'Super Admin' },
      params: { leadId: 'lead-1' },
      body: { ...baseConversionBody(), city_name: 'New Delhi', postal_code: '110001' },
    },
    res
  );

  assert.equal(state.statusCode, 201);
  assert.equal(createdBookings[0].city_id, 'city-del');
  assert.equal(createdBookings[0].igst_amount, 180);
  assert.equal(createdBookings[0].cgst_amount, 0);
  assert.equal(createdBookings[0].final_amount, 1180);
  assert.equal(leadUpdates[0].data.status, 'Booked');
});

test('FIX 1.5: Forged req.body.city_id cannot bypass cross-city check or override lead.city_id', async () => {
  // Case A: Forged own city_id on a lead belonging to Delhi must still fail with 403
  const { createdBookings: createdCross } = buildLeadConvertMocks(
    { city_id: 'city-del', city: { id: 'city-del', name: 'Delhi', state: 'Delhi' } },
    { city_id: 'city-del' }
  );

  await assert.rejects(
    () =>
      bookingController.convertLeadToBooking(
        {
          user: { id: 'cm-mum', role: 'City Manager', cityId: 'city-mum' },
          params: { leadId: 'lead-1' },
          body: { ...baseConversionBody(), city_id: 'city-mum' },
        },
        createMockRes().res
      ),
    (err: any) => err.statusCode === 403
  );
  assert.equal(createdCross.length, 0);

  // Case B: Forged another city_id on an own-city lead must ignore body.city_id and persist lead.city_id
  const { createdBookings: createdOwn } = buildLeadConvertMocks();
  const { res, state } = createMockRes();

  await bookingController.convertLeadToBooking(
    {
      user: { id: 'cm-mum', role: 'City Manager', cityId: 'city-mum' },
      params: { leadId: 'lead-1' },
      body: { ...baseConversionBody(), city_id: 'city-del' },
    },
    res
  );
  assert.equal(state.statusCode, 201);
  assert.equal(createdOwn[0].city_id, 'city-mum');
});

const buildDispatchMocks = (jobOverrides: Record<string, any> = {}, bookingOverrides: Record<string, any> = {}) => {
  const jobUpdates: any[] = [];
  const jobAssignmentHistories: any[] = [];
  const jobHistories: any[] = [];
  const bookingUpdates: any[] = [];
  const bookingHistories: any[] = [];

  currentPrismaMock = {
    user: {
      findUnique: async ({ where }: any) => ({
        id: where.id,
        is_active: true,
        city_id: 'city-mum',
        role: { name: 'Field Staff' },
      }),
    },
    staffAvailability: {
      findFirst: async () => null,
    },
    job: {
      findUnique: async () => ({
        id: 'job-1',
        booking_id: 'bkg-1',
        assigned_user_id: null,
        status: 'Pending',
        estimated_duration_minutes: 60,
        scheduled_start: new Date('2026-12-05T06:30:00.000Z'), // 12:00 IST
        updated_at: new Date('2026-12-01T00:00:00.000Z'),
        booking: {
          id: 'bkg-1',
          city_id: 'city-mum',
          status: 'Pending',
          assigned_at: null,
          ...bookingOverrides,
        },
        ...jobOverrides,
      }),
      findMany: async () => [],
      update: async (args: any) => {
        jobUpdates.push(args);
        return { id: args.where.id, ...args.data };
      },
    },
    jobAssignmentHistory: {
      create: async (args: any) => {
        jobAssignmentHistories.push(args);
        return args;
      },
    },
    jobHistory: {
      create: async (args: any) => {
        jobHistories.push(args);
        return args;
      },
    },
    booking: {
      update: async (args: any) => {
        bookingUpdates.push(args);
        return { id: args.where.id, ...args.data };
      },
    },
    bookingHistory: {
      create: async (args: any) => {
        bookingHistories.push(args);
        return args;
      },
    },
  };

  return { jobUpdates, jobAssignmentHistories, jobHistories, bookingUpdates, bookingHistories };
};

test('FIX 2.1 & 2.4: First assignment populates Booking.assigned_at and keeps job & booking state consistent', async () => {
  const { jobUpdates, jobAssignmentHistories, jobHistories, bookingUpdates, bookingHistories } = buildDispatchMocks();

  const before = Date.now();
  const res = await dispatchService.assignTechnician('job-1', 'tech-1', 'disp-1', '2026-12-01T00:00:00.000Z');
  const after = Date.now();

  assert.equal(res.success, true);
  assert.equal(jobUpdates[0].data.assigned_user_id, 'tech-1');
  assert.equal(jobUpdates[0].data.status, 'Assigned');
  assert.equal(jobAssignmentHistories[0].data.reason, 'Initial Assignment');
  assert.equal(jobHistories[0].data.to_status, 'Assigned');

  assert.equal(bookingUpdates[0].data.status, 'Assigned');
  assert.equal(bookingUpdates[0].data.updated_by, 'disp-1');
  assert.ok(bookingUpdates[0].data.assigned_at instanceof Date);
  assert.ok(bookingUpdates[0].data.assigned_at.getTime() >= before && bookingUpdates[0].data.assigned_at.getTime() <= after);
  assert.equal(bookingHistories[0].data.from_status, 'Pending');
  assert.equal(bookingHistories[0].data.to_status, 'Assigned');
});

test('FIX 2.2 & 2.3: Reassignment on already-assigned booking preserves original assigned_at timestamp', async () => {
  const originalAssignedAt = new Date('2026-11-28T09:15:00.000Z');
  const { jobUpdates, jobAssignmentHistories, bookingUpdates } = buildDispatchMocks(
    { assigned_user_id: 'tech-1', status: 'Assigned' },
    { status: 'Assigned', assigned_at: originalAssignedAt }
  );

  await dispatchService.assignTechnician('job-1', 'tech-2', 'disp-1');

  assert.equal(jobUpdates[0].data.assigned_user_id, 'tech-2');
  assert.equal(jobUpdates[0].data.status, 'Assigned');
  assert.equal(jobAssignmentHistories[0].data.previous_user_id, 'tech-1');
  assert.equal(jobAssignmentHistories[0].data.new_user_id, 'tech-2');
  assert.equal(jobAssignmentHistories[0].data.reason, 'Reassignment');

  assert.equal(bookingUpdates[0].data.status, 'Assigned');
  assert.equal('assigned_at' in bookingUpdates[0].data, false, 'assigned_at must not be overwritten on reassignment');
});

test('FIX 2.5: Existing dispatch guards (OCC version mismatch and overlapping conflict) remain intact and respect tx', async () => {
  buildDispatchMocks();

  // OCC mismatch -> 409
  await assert.rejects(
    () => dispatchService.assignTechnician('job-1', 'tech-1', 'disp-1', '1999-01-01T00:00:00.000Z'),
    (err: any) => err.statusCode === 409
  );

  // Overlapping conflict -> 409 unless overrideConflict=true
  currentPrismaMock.job.findMany = async () => [
    {
      id: 'other-job',
      scheduled_start: new Date('2026-12-05T06:30:00.000Z'),
      estimated_duration_minutes: 60,
    },
  ];
  await assert.rejects(
    () => dispatchService.assignTechnician('job-1', 'tech-1', 'disp-1'),
    (err: any) => err.statusCode === 409
  );

  const txUpdates: any[] = [];
  const customTx: any = new Proxy(
    {},
    {
      get(_target, prop: string) {
        if (prop === 'booking') {
          return {
            update: async (args: any) => {
              txUpdates.push(args);
              return args;
            },
          };
        }
        return prismaProxy[prop];
      },
    }
  );
  const overrideRes = await dispatchService.assignTechnician('job-1', 'tech-1', 'disp-1', undefined, true, customTx);
  assert.equal(overrideRes.success, true);
  assert.equal(txUpdates.length, 1);
  assert.ok(txUpdates[0].data.assigned_at instanceof Date);
});

