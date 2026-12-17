/**
 * @jest-environment jsdom
 */
/**
 * Renderer side of SYSTEM.WAIT_FOR_SERVICES: one request per window, shared by
 * every startup read, that never rejects and never blocks without a bridge.
 */
import {
  whenServicesReady,
  peekServicesReady,
  _resetServicesReadyForTests
} from '../src/renderer/utils/servicesReady';
import { getIpcInvokeTimeout } from '../src/shared/ipcInvokeTimeout';
import { IPC_CHANNELS } from '../src/shared/constants';
import { TIMEOUTS } from '../src/shared/performanceConstants';

beforeEach(() => {
  _resetServicesReadyForTests();
  delete window.electronAPI;
});

test('every caller shares one request to main', async () => {
  const waitForServices = jest.fn(async () => ({ success: true, state: 'ready' }));
  window.electronAPI = { system: { waitForServices } };

  const outcomes = await Promise.all([whenServicesReady(), whenServicesReady()]);
  await whenServicesReady();

  expect(outcomes).toEqual(['ready', 'ready']);
  expect(waitForServices).toHaveBeenCalledTimes(1);
  expect(peekServicesReady()).toBe('ready');
});

test('is unknown while main has not answered', () => {
  window.electronAPI = { system: { waitForServices: () => new Promise(() => {}) } };
  whenServicesReady();
  expect(peekServicesReady()).toBeNull();
});

test('a failed startup, an odd answer or a failed request all read as failed', async () => {
  window.electronAPI = { system: { waitForServices: async () => ({ state: 'failed' }) } };
  await expect(whenServicesReady()).resolves.toBe('failed');

  _resetServicesReadyForTests();
  window.electronAPI = { system: { waitForServices: async () => undefined } };
  await expect(whenServicesReady()).resolves.toBe('failed');

  _resetServicesReadyForTests();
  window.electronAPI = {
    system: {
      waitForServices: async () => {
        throw new Error('IPC timeout');
      }
    }
  };
  await expect(whenServicesReady()).resolves.toBe('failed');
});

test('without the bridge call it does not block the read', async () => {
  window.electronAPI = { system: {} };
  expect(peekServicesReady()).toBe('ready');
  await expect(whenServicesReady()).resolves.toBe('ready');
});

test('the preload waits longer than startup can run', () => {
  // Startup is aborted and marked failed at the hard cap, so main's answer,
  // not a preload timeout, must end the wait.
  expect(getIpcInvokeTimeout(IPC_CHANNELS.SYSTEM.WAIT_FOR_SERVICES)).toBeGreaterThan(
    TIMEOUTS.COORDINATED_STARTUP_HARD_CAP
  );
});
