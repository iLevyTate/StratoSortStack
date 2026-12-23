const fs = require('fs');
const os = require('os');
const path = require('path');
const { LOCK_FILENAME, STALE_HEARTBEAT_MS } = require('../src/main/core/userDataLock');
const {
  resolveUserDataPath,
  isProcessAlive,
  inspectRunningInstance,
  main
} = require('../scripts/check-running-instance');

const isoAgo = (ms) => new Date(Date.now() - ms).toISOString();

describe('check-running-instance dev guard', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-guard-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const writeLock = (payload) =>
    fs.writeFileSync(
      path.join(tmpDir, LOCK_FILENAME),
      typeof payload === 'string' ? payload : JSON.stringify(payload)
    );

  describe('inspectRunningInstance', () => {
    it('allows clean when no lock file exists', () => {
      const result = inspectRunningInstance(tmpDir);
      expect(result.blocked).toBe(false);
      expect(result.reason).toBe('no-lock');
    });

    it('blocks clean when a live process holds the lock', () => {
      writeLock({ pid: process.pid });
      const result = inspectRunningInstance(tmpDir);
      expect(result.blocked).toBe(true);
      expect(result.pid).toBe(process.pid);
      expect(result.reason).toBe('instance-alive');
    });

    it('allows clean when the lock pid is dead (stale lock)', () => {
      // PID 1 is init/system on POSIX and reserved on Windows; a freshly chosen
      // very-high pid is reliably absent. Use a pid we can prove is not alive.
      let deadPid = 2147483646;
      while (isProcessAlive(deadPid)) deadPid -= 1;
      writeLock({ pid: deadPid });
      const result = inspectRunningInstance(tmpDir);
      expect(result.blocked).toBe(false);
      expect(result.reason).toBe('stale');
    });

    it('blocks clean when a live process holds a lock with a fresh heartbeat', () => {
      writeLock({ pid: process.pid, startedAt: isoAgo(60_000), heartbeatAt: isoAgo(10_000) });
      const result = inspectRunningInstance(tmpDir);
      expect(result.blocked).toBe(true);
      expect(result.reason).toBe('instance-alive');
    });

    it('allows clean when the pid is alive but the heartbeat is stale (PID reuse after a crash)', () => {
      // Windows handed the dead app's PID to an unrelated process; the
      // heartbeat stopped long ago, so nothing is holding the lock.
      const heartbeatAt = isoAgo(STALE_HEARTBEAT_MS + 60_000);
      writeLock({ pid: process.pid, startedAt: isoAgo(2 * STALE_HEARTBEAT_MS), heartbeatAt });
      const result = inspectRunningInstance(tmpDir);
      expect(result.blocked).toBe(false);
      expect(result.pid).toBe(process.pid);
      expect(result.reason).toBe('stale-heartbeat');
      expect(result.heartbeatAt).toBe(heartbeatAt);
    });

    it('keeps blocking on pid alone when the lock has no heartbeat', () => {
      writeLock({ pid: process.pid, startedAt: isoAgo(10_000) });
      const result = inspectRunningInstance(tmpDir);
      expect(result.blocked).toBe(true);
      expect(result.reason).toBe('instance-alive');
    });

    it('allows clean when the lock is unparseable (mid-write/corrupt)', () => {
      writeLock('{ not valid json');
      const result = inspectRunningInstance(tmpDir);
      expect(result.blocked).toBe(false);
      expect(result.reason).toBe('unparseable');
    });

    it('allows clean when the lock has no usable pid', () => {
      writeLock({ startedAt: 'whenever' });
      const result = inspectRunningInstance(tmpDir);
      expect(result.blocked).toBe(false);
      expect(result.reason).toBe('stale');
    });
  });

  describe('main', () => {
    const ORIGINAL_ENV = process.env.STRATOSORT_E2E_USER_DATA;

    afterEach(() => {
      jest.restoreAllMocks();
      if (ORIGINAL_ENV === undefined) {
        delete process.env.STRATOSORT_E2E_USER_DATA;
      } else {
        process.env.STRATOSORT_E2E_USER_DATA = ORIGINAL_ENV;
      }
    });

    it('notes an ignored stale-heartbeat lock and lets the launch continue', () => {
      process.env.STRATOSORT_E2E_USER_DATA = tmpDir;
      const heartbeatAt = isoAgo(STALE_HEARTBEAT_MS + 60_000);
      writeLock({ pid: process.pid, heartbeatAt });
      const log = jest.spyOn(console, 'log').mockImplementation(() => {});
      const exit = jest.spyOn(process, 'exit').mockImplementation(() => {});

      main();

      expect(exit).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledTimes(1);
      expect(log.mock.calls[0][0]).toContain(`pid ${process.pid}`);
      expect(log.mock.calls[0][0]).toContain(heartbeatAt);
    });
  });

  describe('isProcessAlive', () => {
    it('returns true for the current process', () => {
      expect(isProcessAlive(process.pid)).toBe(true);
    });

    it('returns false for invalid pids', () => {
      expect(isProcessAlive(0)).toBe(false);
      expect(isProcessAlive(-1)).toBe(false);
      expect(isProcessAlive(NaN)).toBe(false);
      expect(isProcessAlive(1.5)).toBe(false);
    });
  });

  describe('resolveUserDataPath', () => {
    const ORIGINAL_ENV = process.env.STRATOSORT_E2E_USER_DATA;

    afterEach(() => {
      if (ORIGINAL_ENV === undefined) {
        delete process.env.STRATOSORT_E2E_USER_DATA;
      } else {
        process.env.STRATOSORT_E2E_USER_DATA = ORIGINAL_ENV;
      }
    });

    it('honours the E2E userData override', () => {
      process.env.STRATOSORT_E2E_USER_DATA = tmpDir;
      expect(resolveUserDataPath()).toBe(tmpDir);
    });

    it('resolves to a "StratoSort Stack" directory by default', () => {
      delete process.env.STRATOSORT_E2E_USER_DATA;
      expect(resolveUserDataPath().endsWith(path.join('', 'StratoSort Stack'))).toBe(true);
    });
  });
});
