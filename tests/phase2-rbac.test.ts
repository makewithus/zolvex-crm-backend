import test from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';

// Programmable Prisma mock installed BEFORE requiring application modules that do `new PrismaClient()`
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
          if (typeof currentPrismaMock.$transaction === 'function') {
            return currentPrismaMock.$transaction(fnOrArray);
          }
          if (typeof fnOrArray === 'function') {
            return fnOrArray(prismaProxy);
          }
          return Promise.all(fnOrArray);
        };
      }
      if (prop === '$queryRaw') {
        return async (...args: any[]) => {
          if (typeof currentPrismaMock.$queryRaw === 'function') {
            return currentPrismaMock.$queryRaw(...args);
          }
          return [];
        };
      }
      if (prop === '$disconnect' || prop === '$connect') {
        return async () => undefined;
      }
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

// Load modules AFTER installing @prisma/client hook
const userService = require('../src/services/user.service');
const dashboardService = require('../src/services/dashboard.service');
const alertService = require('../src/services/alert.service');
const searchService = require('../src/services/search.service');
const complaintController = require('../src/controllers/complaint.controller').ComplaintController;
const jobController = require('../src/controllers/job.controller');
const reportController = require('../src/controllers/report.controller');
const invoiceController = require('../src/controllers/invoice.controller');
const paymentController = require('../src/controllers/payment.controller');
const paymentService = require('../src/services/payment.service');
const bookingController = require('../src/controllers/booking.controller');
const leadController = require('../src/controllers/lead.controller');
const lostReasonRoutes = require('../src/routes/v1/lostReason.routes').default;
const complaintRoutes = require('../src/routes/v1/complaint.routes').default;

const createMockRes = () => {
  const state: any = { statusCode: 200, body: null, headers: {} };
  const res: any = {
    status(code: number) {
      state.statusCode = code;
      return this;
    },
    json(payload: any) {
      state.body = payload;
      return this;
    },
    setHeader(k: string, v: string) {
      state.headers[k] = v;
    },
  };
  return { res, state };
};

test('City Manager cannot escalate roles or manage users across cities', async () => {
  const cmActor = { id: 'cm-1', role: 'City Manager', cityId: 'city-mum' };

  currentPrismaMock = {
    role: {
      findUnique: async ({ where }: any) => {
        if (where.id === 'role-admin') return { id: 'role-admin', name: 'Super Admin' };
        if (where.id === 'role-field') return { id: 'role-field', name: 'Field Staff' };
        return null;
      },
    },
    user: {
      findUnique: async ({ where }: any) => {
        if (where.id === 'u-del') return { id: 'u-del', city_id: 'city-del', role: { name: 'Field Staff' } };
        if (where.id === 'u-admin') return { id: 'u-admin', city_id: 'city-mum', role: { name: 'Super Admin' } };
        return { id: where.id, city_id: 'city-mum', role_id: 'role-field', role: { name: 'Field Staff' } };
      },
      create: async ({ data }: any) => ({ id: 'created-1', ...data }),
    },
  };

  await assert.rejects(
    () => userService.createUser({ name: 'Bad Admin', phone: '9000000001', role_id: 'role-admin', city_id: 'city-mum' }, 'Pass123!', cmActor),
    (err: any) => err.statusCode === 403
  );

  await assert.rejects(
    () => userService.createUser({ name: 'Cross City', phone: '9000000002', role_id: 'role-field', city_id: 'city-del' }, 'Pass123!', cmActor),
    (err: any) => err.statusCode === 403
  );

  const created = await userService.createUser(
    { name: 'Mumbai Tech', phone: '9000000003', role_id: 'role-field' },
    'Pass123!',
    cmActor
  );
  assert.equal(created.city_id, 'city-mum');

  await assert.rejects(
    () => userService.updateUser('u-del', { name: 'Tamper' }, cmActor),
    (err: any) => err.statusCode === 403
  );

  await assert.rejects(
    () => userService.updateUser('u-admin', { name: 'Tamper Admin' }, cmActor),
    (err: any) => err.statusCode === 403
  );

  await assert.rejects(
    () => userService.resetPassword('u-del', 'NewPass123!', cmActor),
    (err: any) => err.statusCode === 403
  );

  let capturedWhere: any = null;
  currentPrismaMock.user.findMany = async ({ where }: any) => {
    capturedWhere = where;
    return [];
  };
  await userService.getAssignableUsers('City Manager', undefined);
  assert.equal(capturedWhere.city_id, '__NO_CITY__');
});

test('jobController and reportController read user.cityId accurately and block cross-city access', async () => {
  const jobWheres: any[] = [];
  let seenInvoiceAggWhere: any = null;

  currentPrismaMock = {
    job: {
      findMany: async ({ where }: any) => {
        jobWheres.push(where);
        return [];
      },
      findUnique: async () => ({ id: 'job-1', assigned_user_id: 'tech-2', booking: { city_id: 'city-del' } }),
    },
    invoice: {
      aggregate: async ({ where }: any) => {
        seenInvoiceAggWhere = where;
        return { _sum: { final_amount: 100, total_tax_amount: 18, base_amount: 82 }, _count: { id: 1 } };
      },
    },
  };

  const cmUser = { id: 'cm-1', role: 'City Manager', cityId: 'city-mum' };
  await jobController.getJobs({ user: cmUser, query: { city_id: 'city-del' } } as any, createMockRes().res);
  assert.equal(jobWheres[0].booking.city_id, 'city-mum');

  await jobController.getCalendarJobs(
    { user: cmUser, query: { start_date: '2026-11-01', end_date: '2026-11-30', city_id: 'city-del' } } as any,
    createMockRes().res
  );
  assert.equal(jobWheres[1].booking.city_id, 'city-mum');

  await assert.rejects(
    () => jobController.getJobById({ user: cmUser, params: { id: 'job-1' } } as any, createMockRes().res),
    (err: any) => err.statusCode === 403
  );

  await assert.rejects(
    () => jobController.assignJob({ user: cmUser, params: { id: 'job-1' }, body: { assigned_user_id: 'u1' } } as any, createMockRes().res),
    (err: any) => err.statusCode === 403
  );

  await assert.rejects(
    () => jobController.getJobById({ user: { id: 'tech-1', role: 'Field Staff' }, params: { id: 'job-1' } } as any, createMockRes().res),
    (err: any) => err.statusCode === 403
  );

  await reportController.getDashboardKPIs({ user: cmUser, query: { city_id: 'city-del' } } as any, createMockRes().res);
  assert.equal(seenInvoiceAggWhere.city_id, 'city-mum');
});

test('Field Staff gets role-scoped dashboard KPIs, complaints, alerts, and global search', async () => {
  const jobWhereSeen: any[] = [];
  currentPrismaMock = {
    job: {
      count: async ({ where }: any) => { jobWhereSeen.push(where); return 3; },
    },
    complaint: {
      findMany: async ({ where }: any) => [{ id: 'c1', whereSeen: where }],
      count: async () => 2,
    },
    customer: { findMany: async () => [] },
    booking: { findMany: async () => [], findFirst: async () => null },
    lead: { findFirst: async () => null, findMany: async () => [{ id: 'should-not-run' }], count: async () => 99 },
    invoice: { findMany: async () => [{ id: 'should-not-run' }], count: async () => 99 },
    expense: { count: async () => 99 },
  };

  const kpis = await dashboardService.getDashboardKPIs('Field Staff', undefined, 'tech-9');
  assert.equal(kpis.assigned_jobs, 3);
  assert.ok(!('total_revenue' in kpis));
  assert.ok(jobWhereSeen.every(w => w.assigned_user_id === 'tech-9'));

  const { res: compRes, state: compState } = createMockRes();
  await complaintController.getComplaints({ user: { id: 'tech-9', role: 'Field Staff' }, query: {} }, compRes);
  assert.equal(compState.body[0].whereSeen.assigned_to, 'tech-9');

  const alerts = await alertService.getAlertsSummary({ id: 'tech-9', role: 'Field Staff' });
  assert.equal(alerts.openComplaints, 2);
  assert.equal(alerts.newLeads, 0);
  assert.equal(alerts.unpaidInvoices, 0);
  assert.equal(alerts.pendingExpenses, 0);

  const search = await searchService.globalSearch('9876', { id: 'tech-9', role: 'Field Staff' });
  assert.deepEqual(search.leads, []);
  assert.deepEqual(search.invoices, []);
});

test('invoiceController, paymentController/Service, bookingController, and leadController enforce City Manager city isolation', async () => {
  const cmUser = { id: 'cm-1', role: 'City Manager', cityId: 'city-mum' };
  const invoiceWheres: any[] = [];
  let capturedPayListWhere: any = null;
  let leadUpdated = false;

  currentPrismaMock = {
    customer: {
      findUnique: async () => ({ id: 'cust-1', phone: '+919876543210' }),
    },
    invoice: {
      findMany: async ({ where }: any) => { invoiceWheres.push(where); return []; },
      findUnique: async () => ({ id: 'inv-del', city_id: 'city-del', booking_id: 'b-del', status: 'Issued', invoice_number: 'INV-1' }),
    },
    payment: {
      findMany: async ({ where }: any) => { capturedPayListWhere = where; return []; },
      findUnique: async () => ({ id: 'pay-1', invoice: { city_id: 'city-del' } }),
    },
    booking: {
      findUnique: async () => ({ id: 'b-del', city_id: 'city-del', assigned_user_id: null, job: { assigned_user_id: 'tech-2' } }),
    },
    lead: {
      findFirst: async () => ({ id: 'lead-del', city_id: 'city-del' }),
      update: async () => { leadUpdated = true; return {}; },
    },
    $queryRaw: async () => [{ id: 'inv-del' }],
  };

  await invoiceController.getInvoices({ user: cmUser, query: { city_id: 'city-del' } } as any, createMockRes().res);
  assert.equal(invoiceWheres[0].city_id, 'city-mum');

  await invoiceController.getCustomerInvoices({ user: cmUser, params: { id: 'cust-1' } } as any, createMockRes().res);
  assert.equal(invoiceWheres[1].city_id, 'city-mum');

  let capturedNextErr: any = null;
  await invoiceController.getInvoiceById({ user: cmUser, params: { id: 'inv-del' } } as any, createMockRes().res, (e: any) => { capturedNextErr = e; });
  assert.equal(capturedNextErr?.statusCode, 403);

  let capturedPdfErr: any = null;
  await invoiceController.generatePdf({ user: cmUser, params: { id: 'inv-del' } } as any, createMockRes().res, (e: any) => { capturedPdfErr = e; });
  assert.equal(capturedPdfErr?.statusCode, 403);

  let capturedStatusErr: any = null;
  await invoiceController.updateInvoiceStatus({ user: cmUser, params: { id: 'inv-del' }, body: { status: 'Issued' } } as any, createMockRes().res, (e: any) => { capturedStatusErr = e; });
  assert.equal(capturedStatusErr?.statusCode, 403);

  await paymentController.getPayments({ user: cmUser, query: {} } as any, createMockRes().res);
  assert.deepEqual(capturedPayListWhere.invoice, { city_id: 'city-mum' });

  let capturedPayErr: any = null;
  await paymentController.getPaymentById({ user: cmUser, params: { id: 'pay-1' } } as any, createMockRes().res, (e: any) => { capturedPayErr = e; });
  assert.equal(capturedPayErr?.statusCode, 403);

  await assert.rejects(
    () => paymentService.recordPayment({ invoice_id: 'inv-del', amount: 100, payment_method: 'Cash' }, cmUser.id, cmUser.role, '127.0.0.1', 'city-mum'),
    (err: any) => err.statusCode === 403
  );

  await assert.rejects(
    () => bookingController.getBookingById({ user: cmUser, params: { id: 'b-del' } } as any, createMockRes().res),
    (err: any) => err.statusCode === 403
  );
  await assert.rejects(
    () => bookingController.updateBooking({ user: cmUser, params: { id: 'b-del' }, body: {} } as any, createMockRes().res),
    (err: any) => err.statusCode === 403
  );

  await assert.rejects(
    () => leadController.updateLead({ user: cmUser, params: { id: 'lead-del' }, body: { status: 'Contacted' } } as any, createMockRes().res),
    (err: any) => err.statusCode === 403
  );
  await assert.rejects(
    () => leadController.addLeadNote({ user: cmUser, params: { id: 'lead-del' }, body: { note_text: 'hi' } } as any, createMockRes().res),
    (err: any) => err.statusCode === 403
  );
  assert.equal(leadUpdated, false);

  // Route-level guard checks
  const lostPostLayer = (lostReasonRoutes.stack || []).find((l: any) => l.route?.path === '/' && l.route?.methods?.post);
  assert.ok(lostPostLayer && lostPostLayer.route.stack.length >= 2, 'POST /lost-reasons must enforce authorize middleware');
  const complaintGetLayer = (complaintRoutes.stack || []).find((l: any) => l.route?.path === '/' && l.route?.methods?.get);
  assert.ok(complaintGetLayer, 'GET /complaints route mounted');
});
