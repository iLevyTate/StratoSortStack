/**
 * SYSTEM.WAIT_FOR_SERVICES (src/main/ipc/system.js): held open until
 * coordinated startup settles (core/servicesReadiness.js), then answers the
 * outcome; answers at once after that.
 */
jest.mock('../src/main/ipc/ipcWrappers', () => ({
  createHandler: jest.fn(({ handler }) => handler),
  createErrorResponse: jest.fn((error) => ({ success: false, error: error.message })),
  canceledResponse: jest.fn(),
  safeHandle: (ipcMain, channel, handler) => {
    ipcMain.handle(channel, handler);
  }
}));

const { IPC_CHANNELS } = require('../src/shared/constants');
const readiness = require('../src/main/core/servicesReadiness');

describe('SYSTEM.WAIT_FOR_SERVICES', () => {
  let handlers;

  beforeEach(() => {
    readiness._resetServicesReadinessForTests();
    handlers = {};
    const ipcMain = { handle: jest.fn((channel, handler) => (handlers[channel] = handler)) };
    require('../src/main/ipc/system')({
      ipcMain,
      IPC_CHANNELS,
      logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
      systemAnalytics: { collectMetrics: jest.fn() },
      getServiceIntegration: () => ({})
    });
  });

  const wait = () => handlers[IPC_CHANNELS.SYSTEM.WAIT_FOR_SERVICES]({ sender: { id: 1 } });

  test('answers only once startup has attached the services', async () => {
    let answered = false;
    const pending = wait().then((result) => {
      answered = true;
      return result;
    });
    await Promise.resolve();
    expect(answered).toBe(false);

    readiness.markServicesReady();
    await expect(pending).resolves.toEqual({ success: true, state: 'ready' });
  });

  test('a failed startup answers failed, and later calls answer at once', async () => {
    readiness.markServicesFailed();
    await expect(wait()).resolves.toEqual({ success: true, state: 'failed' });
    await expect(wait()).resolves.toEqual({ success: true, state: 'failed' });
  });
});
