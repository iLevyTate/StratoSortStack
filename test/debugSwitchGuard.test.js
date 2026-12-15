const {
  BLOCKED_DEBUG_SWITCHES,
  findBlockedDebugSwitch,
  refusePackagedDebugSwitches
} = require('../src/main/core/debugSwitchGuard');

function makeApp({ isPackaged = true, switches = [] } = {}) {
  return {
    isPackaged,
    commandLine: { hasSwitch: jest.fn((name) => switches.includes(name)) },
    exit: jest.fn()
  };
}

describe('debugSwitchGuard', () => {
  test.each(BLOCKED_DEBUG_SWITCHES)('a packaged app exits when launched with --%s', (name) => {
    const app = makeApp({ switches: [name] });
    const log = jest.fn();
    expect(refusePackagedDebugSwitches(app, { argv: [], log })).toBe(true);
    expect(app.exit).toHaveBeenCalledWith(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining(`--${name}`));
  });

  test('catches a switch present only in argv, with or without a value', () => {
    expect(findBlockedDebugSwitch({ hasSwitch: () => false }, ['app.exe', '--inspect=9229'])).toBe(
      'inspect'
    );
    expect(
      findBlockedDebugSwitch({ hasSwitch: () => false }, ['app.exe', '--remote-debugging-pipe'])
    ).toBe('remote-debugging-pipe');
    // A longer flag that merely starts with a blocked name is not a match.
    expect(findBlockedDebugSwitch({ hasSwitch: () => false }, ['--inspector-ui'])).toBeNull();
  });

  test('a packaged app without debugging switches starts normally', () => {
    const app = makeApp({ switches: ['no-sandbox'] });
    expect(refusePackagedDebugSwitches(app, { argv: ['app.exe', '--no-sandbox'] })).toBe(false);
    expect(app.exit).not.toHaveBeenCalled();
  });

  test('development and test runs keep their debugging switches', () => {
    const app = makeApp({ isPackaged: false, switches: ['remote-debugging-port', 'inspect'] });
    expect(
      refusePackagedDebugSwitches(app, { argv: ['electron', '--remote-debugging-port=0'] })
    ).toBe(false);
    expect(app.exit).not.toHaveBeenCalled();
  });
});
