'use strict';
const reducer = require('../../../src/renderer/store/slices/mcpServerSlice').default;
const {
  enableMcpServer,
  disableMcpServer,
  rotateToken,
  refreshStatus,
  statusPushed
} = require('../../../src/renderer/store/slices/mcpServerSlice');

describe('mcpServerSlice', () => {
  test('initial state', () => {
    const s = reducer(undefined, { type: '@@INIT' });
    expect(s).toEqual({
      enabled: false,
      status: 'stopped',
      port: null,
      tokenMasked: null,
      lastError: null,
      notice: null,
      isWorking: false
    });
  });

  test('a pushed status carries the port-moved notice, and a null clears it', () => {
    const notice = 'Port 53827 was in use by another program, so StratoSort moved the server.';
    let s = reducer(undefined, statusPushed({ status: 'running', port: 21000, notice }));
    expect(s.notice).toBe(notice);
    // A payload without the key leaves it alone.
    s = reducer(s, statusPushed({ status: 'running', port: 21000 }));
    expect(s.notice).toBe(notice);
    s = reducer(s, statusPushed({ status: 'stopped', port: null, notice: null }));
    expect(s.notice).toBeNull();
  });

  test('enable.fulfilled marks running with port and tokenMasked', () => {
    const s = reducer(
      undefined,
      enableMcpServer.fulfilled({ port: 53827, tokenMasked: 'abcd....' }, 'req')
    );
    expect(s.status).toBe('running');
    expect(s.port).toBe(53827);
    expect(s.enabled).toBe(true);
  });

  test('disable.fulfilled returns to stopped', () => {
    const s = reducer(
      {
        status: 'running',
        enabled: true,
        port: 53827,
        tokenMasked: 'abcd',
        lastError: null,
        isWorking: false
      },
      disableMcpServer.fulfilled()
    );
    expect(s.status).toBe('stopped');
    expect(s.enabled).toBe(false);
    expect(s.port).toBe(null);
  });

  test('refreshStatus.fulfilled merges only the status allowlist, not arbitrary payload keys', () => {
    const s = reducer(
      undefined,
      refreshStatus.fulfilled(
        // A future/rogue payload carrying extra keys must NOT leak into state.
        { status: 'running', port: 42, enabled: true, isWorking: true, lastError: 'leak' },
        'req'
      )
    );
    expect(s.status).toBe('running');
    expect(s.port).toBe(42);
    expect(s.enabled).toBe(true);
    // Control flags owned by the slice are untouched by the IPC payload.
    expect(s.isWorking).toBe(false);
    expect(s.lastError).toBe(null);
  });

  test('refreshStatus.rejected surfaces the error in lastError', () => {
    const s = reducer(undefined, refreshStatus.rejected(new Error('status() failed'), 'req'));
    expect(s.lastError).toBe('status() failed');
  });
});
