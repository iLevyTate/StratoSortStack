/**
 * @jest-environment node
 */
/**
 * The window opens before coordinated startup attaches ServiceIntegration's
 * services, and startup reads in the renderer wait on SYSTEM.WAIT_FOR_SERVICES
 * (core/servicesReadiness.js). Every way startup ends must settle that wait:
 * ready when service integration finished (in time or late), failed when
 * startup failed or hit the hard cap. A wait left open would keep the
 * dashboard on "Loading…" and Undo empty until its own IPC timeout.
 */
jest.mock('electron', () => require('./loadSimpleMain').electronMockFactory());
jest.mock('chokidar', () => ({ watch: jest.fn() }));
jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../../src/main/core/userDataLock', () =>
  require('./loadSimpleMain').userDataLockMockFactory()
);
jest.mock('../../../src/main/core/createWindow', () =>
  require('./loadSimpleMain').createWindowMockFactory()
);

const { loadSimpleMain } = require('./loadSimpleMain');
const { TIMEOUTS } = require('../../../src/shared/performanceConstants');
const readiness = require('../../../src/main/core/servicesReadiness');

const SOFT_MS = TIMEOUTS.COORDINATED_STARTUP_SOFT;
const HARD_MS = TIMEOUTS.COORDINATED_STARTUP_HARD_CAP;

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeStartupManager(servicesDone) {
  return {
    startup: jest.fn(async ({ signal }) => {
      const aborted = new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('Startup aborted')), {
          once: true
        });
      });
      return Promise.race([servicesDone.promise, aborted]);
    }),
    abortStartup: jest.fn()
  };
}

function makeIntegration({ initializes = true } = {}) {
  return {
    initialized: false,
    initialize: jest.fn(async function initialize() {
      // ServiceIntegration resolves either way; a failure leaves it false.
      this.initialized = initializes;
      return initializes ? {} : { errors: [{ service: 'analysisHistory' }] };
    })
  };
}

let harness;

beforeAll(() => {
  harness = loadSimpleMain();
});

afterAll(() => {
  harness.dispose();
});

beforeEach(() => {
  readiness._resetServicesReadinessForTests();
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('coordinated startup settles the services wait', () => {
  test('stays starting while services load, then ready once integration is up', async () => {
    const servicesDone = deferred();
    const integration = makeIntegration();
    const resultPromise = harness.mod.runCoordinatedStartupInBackground(
      makeStartupManager(servicesDone),
      integration
    );
    await jest.advanceTimersByTimeAsync(10_000);
    expect(readiness.getServicesState()).toBe('starting');

    servicesDone.resolve({ success: true });
    await resultPromise;
    expect(readiness.getServicesState()).toBe('ready');
    await expect(readiness.whenServicesSettled()).resolves.toBe('ready');
  });

  test('a startup that outlives the soft timeout becomes ready when it finishes', async () => {
    const servicesDone = deferred();
    const resultPromise = harness.mod.runCoordinatedStartupInBackground(
      makeStartupManager(servicesDone),
      makeIntegration()
    );
    await jest.advanceTimersByTimeAsync(SOFT_MS);
    const result = await resultPromise;
    expect(result.timedOut).toBe(true);
    // Degraded for the banner, but the services are not there yet.
    expect(readiness.getServicesState()).toBe('starting');

    servicesDone.resolve({ success: true });
    await result.lateCompletion;
    expect(readiness.getServicesState()).toBe('ready');
  });

  test('the hard cap settles the wait as failed', async () => {
    const resultPromise = harness.mod.runCoordinatedStartupInBackground(
      makeStartupManager(deferred()), // never finishes
      makeIntegration()
    );
    await jest.advanceTimersByTimeAsync(SOFT_MS);
    const result = await resultPromise;
    await jest.advanceTimersByTimeAsync(HARD_MS - SOFT_MS);
    await result.lateCompletion;
    expect(readiness.getServicesState()).toBe('failed');
  });

  test('the hard cap settles the wait even when startup ignores the abort', async () => {
    const stuck = { startup: jest.fn(() => new Promise(() => {})), abortStartup: jest.fn() };
    const resultPromise = harness.mod.runCoordinatedStartupInBackground(stuck, makeIntegration());
    await jest.advanceTimersByTimeAsync(SOFT_MS);
    await resultPromise;
    expect(readiness.getServicesState()).toBe('starting');
    await jest.advanceTimersByTimeAsync(HARD_MS - SOFT_MS);
    expect(readiness.getServicesState()).toBe('failed');
  });

  test('a quit settles the wait at once, whether or not startup has begun', () => {
    // A window still waiting gets its answer instead of a call left open.
    harness.mod.abortCoordinatedStartup('Application quitting');
    expect(readiness.getServicesState()).toBe('failed');
  });

  test('service integration that does not initialize settles the wait as failed', async () => {
    const servicesDone = deferred();
    const resultPromise = harness.mod.runCoordinatedStartupInBackground(
      makeStartupManager(servicesDone),
      makeIntegration({ initializes: false })
    );
    servicesDone.resolve({ success: true });
    const result = await resultPromise;
    expect(result.degraded).toBe(true);
    expect(readiness.getServicesState()).toBe('failed');
  });

  test('one core service failing leaves the attached services readable', async () => {
    // A full disk stops analysisHistory initializing; undo, the ready queue
    // and suggestions are attached and answer. Startup is still degraded.
    const servicesDone = deferred();
    const integration = Object.assign(makeIntegration({ initializes: false }), {
      analysisHistory: {},
      undoRedo: {},
      processingState: {},
      suggestionService: {}
    });
    const resultPromise = harness.mod.runCoordinatedStartupInBackground(
      makeStartupManager(servicesDone),
      integration
    );
    servicesDone.resolve({ success: true });
    const result = await resultPromise;
    expect(result.degraded).toBe(true);
    expect(readiness.getServicesState()).toBe('ready');
  });
});

describe('servicesReadiness', () => {
  test('settles once: a later ready does not undo a failure', async () => {
    readiness.markServicesFailed();
    readiness.markServicesReady();
    expect(readiness.getServicesState()).toBe('failed');
    await expect(readiness.whenServicesSettled()).resolves.toBe('failed');
  });

  test('a wait started before startup ends resolves when it ends', async () => {
    const wait = readiness.whenServicesSettled();
    readiness.markServicesReady();
    await expect(wait).resolves.toBe('ready');
  });
});
