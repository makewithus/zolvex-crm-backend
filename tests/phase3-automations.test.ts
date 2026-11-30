import test from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import axios from 'axios';

// Programmable Prisma mock BEFORE loading src/lib/prisma and automation modules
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
          if (methodName === 'findMany') return [];
          return null;
        };
      },
    }
  );

const prismaProxy: any = new Proxy(
  {},
  {
    get(_target, prop: string) {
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

const { eventBus } = require('../src/events/eventBus');
const { processScheduledTasks } = require('../src/workers/cronSweeper');
const { registerComplaintAutomations } = require('../src/automations/complaintAutomations');
const { MetaWhatsAppProvider } = require('../src/providers/MetaWhatsAppProvider');
const { templateRenderer } = require('../src/providers/TemplateRenderer');
const sharedPrisma = require('../src/lib/prisma').default;

test('eventBus.publishAsync rethrows when rethrow=true while preserving isolated default publishAsync', async () => {
  eventBus.subscribe('Test.AsyncFail', async () => {
    await new Promise(r => setTimeout(r, 10));
    throw new Error('async handler boom');
  });

  // Default behavior: error logged, caller not crashed
  await eventBus.publishAsync('Test.AsyncFail', { ok: true });

  // CronSweeper mode: rethrow=true surfaces the async failure
  await assert.rejects(
    () => eventBus.publishAsync('Test.AsyncFail', { ok: true }, { rethrow: true }),
    /async handler boom/
  );

  (eventBus as any).emitter.removeAllListeners('Test.AsyncFail');
});

test('CronSweeper releases lock and logs FAILED instead of deleting task when async handler throws', async () => {
  const deletedIds: string[] = [];
  const unlockedUpdates: any[] = [];
  const logs: any[] = [];

  const sampleTask = {
    id: 'task-1',
    task_name: 'FAILING_TASK',
    correlation_id: 'corr-1',
    idempotency_key: 'idem-1',
    attempts: 0,
    max_attempts: 3,
    payload: {},
    metadata: {},
  };

  currentPrismaMock = {
    scheduledTask: {
      findMany: async () => [sampleTask],
      updateMany: async () => ({ count: 1 }),
      update: async (args: any) => { unlockedUpdates.push(args); return sampleTask; },
      delete: async ({ where }: any) => { deletedIds.push(where.id); return sampleTask; },
    },
    automationExecutionLog: {
      create: async ({ data }: any) => { logs.push(data); return data; },
    },
  };

  eventBus.subscribe('ScheduledTask.FAILING_TASK', async () => {
    await new Promise(r => setTimeout(r, 10));
    throw new Error('DB outage during task');
  });

  await processScheduledTasks();

  assert.equal(deletedIds.length, 0, 'Failed scheduled task must NOT be deleted');
  assert.equal(unlockedUpdates.length, 1, 'Lock must be released on failure');
  assert.equal(unlockedUpdates[0].data.locked_at, null);
  assert.equal(unlockedUpdates[0].data.last_error, 'DB outage during task');
  assert.equal(logs.length, 1);
  assert.equal(logs[0].status, 'FAILED');

  (eventBus as any).emitter.removeAllListeners('ScheduledTask.FAILING_TASK');
});

test('CronSweeper logs SUCCESS and deletes task only after async handler resolves', async () => {
  const deletedIds: string[] = [];
  const logs: any[] = [];
  let handlerFinished = false;

  const sampleTask = {
    id: 'task-2',
    task_name: 'SUCCEEDING_TASK',
    correlation_id: 'corr-2',
    idempotency_key: 'idem-2',
    attempts: 0,
    max_attempts: 3,
    payload: {},
    metadata: {},
  };

  currentPrismaMock = {
    scheduledTask: {
      findMany: async () => [sampleTask],
      updateMany: async () => ({ count: 1 }),
      delete: async ({ where }: any) => {
        assert.equal(handlerFinished, true, 'Task deleted only after async listener completed');
        deletedIds.push(where.id);
        return sampleTask;
      },
    },
    automationExecutionLog: {
      create: async ({ data }: any) => { logs.push(data); return data; },
    },
  };

  eventBus.subscribe('ScheduledTask.SUCCEEDING_TASK', async () => {
    await new Promise(r => setTimeout(r, 15));
    handlerFinished = true;
  });

  await processScheduledTasks();

  assert.deepEqual(deletedIds, ['task-2']);
  assert.equal(logs[0].status, 'SUCCESS');

  (eventBus as any).emitter.removeAllListeners('ScheduledTask.SUCCEEDING_TASK');
});

test('Complaint automations match ComplaintService complaint_id strings and default null customer names cleanly', async () => {
  const queuedNotifications: any[] = [];
  const logs: any[] = [];
  let seenFindFirstWhere: any = null;

  currentPrismaMock = {
    automationExecutionLog: {
      findFirst: async () => null,
      create: async ({ data }: any) => { logs.push(data); return data; },
    },
    complaint: {
      findFirst: async ({ where }: any) => {
        seenFindFirstWhere = where;
        return {
          id: 'uuid-cmp-1',
          complaint_id: 'CMP-2026-0001',
          status: 'Open',
          subject: 'AC still dripping',
          customer: { name: null, phone: '9876543210' },
        };
      },
    },
    notificationQueue: {
      findFirst: async () => null,
      create: async ({ data }: any) => { queuedNotifications.push(data); return data; },
    },
  };

  registerComplaintAutomations();
  await eventBus.publishAsync('Complaint.Created', { complaint_id: 'CMP-2026-0001' }, { rethrow: true });

  assert.deepEqual(seenFindFirstWhere, {
    OR: [{ id: 'CMP-2026-0001' }, { complaint_id: 'CMP-2026-0001' }],
  });
  assert.equal(queuedNotifications.length, 1);
  assert.equal(queuedNotifications[0].payload.customer_name, 'Customer');

  // Verify TemplateRenderer accepts the queued payload cleanly
  const rendered = templateRenderer.render(
    queuedNotifications[0].template_code,
    queuedNotifications[0].payload,
    '1.0',
    queuedNotifications[0].recipient_id
  );
  assert.ok(rendered.body.includes('Hi Customer'));
  assert.ok(logs.some(l => l.status === 'SUCCESS'));

  (eventBus as any).emitter.removeAllListeners('Complaint.Created');
  (eventBus as any).emitter.removeAllListeners('Complaint.Resolved');
  (eventBus as any).emitter.removeAllListeners('Complaint.Escalated');
});

test('MetaWhatsAppProvider normalizes legacy 10-digit/91 numbers in validate() and send()', async () => {
  process.env.META_ACCESS_TOKEN = 'test_token';
  process.env.META_PHONE_NUMBER_ID = '123456';

  const provider = new MetaWhatsAppProvider();
  assert.equal(provider.validate('9876543210'), true);
  assert.equal(provider.validate('919876543210'), true);
  assert.equal(provider.validate('09876543210'), true);
  assert.equal(provider.validate('+91 98765-43210'), true);
  assert.equal(provider.validate('not-a-phone'), false);

  const origPost = axios.post;
  let postedBody: any = null;
  try {
    (axios as any).post = async (_url: string, body: any) => {
      postedBody = body;
      return { status: 200, data: { messages: [{ id: 'wamid.test.1' }] } };
    };
    const res = await provider.send({
      to: '9876543210',
      body: 'Hello test',
      template_code: 'booking_confirmed_v1',
      payload_version: '1.0',
    });
    assert.equal(res.success, true);
    assert.equal(postedBody.to, '+919876543210');
  } finally {
    (axios as any).post = origPost;
  }

  // Shared Prisma module resolves cleanly
  assert.ok(sharedPrisma);
});
