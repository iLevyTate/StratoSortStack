const electron = require('electron');
const { devOnlyEnv, isPackagedApp } = require('../src/main/utils/packagedEnv');

describe('packagedEnv', () => {
  const NAME = 'STRATOSORT_TEST_DEV_ONLY_OVERRIDE';
  const wasPackaged = electron.app.isPackaged;

  afterEach(() => {
    electron.app.isPackaged = wasPackaged;
    delete process.env[NAME];
  });

  test('development and test runs read the override', () => {
    electron.app.isPackaged = false;
    process.env[NAME] = '/custom/llama-server';
    expect(isPackagedApp()).toBe(false);
    expect(devOnlyEnv(NAME)).toBe('/custom/llama-server');
  });

  test('a packaged build ignores the override', () => {
    electron.app.isPackaged = true;
    process.env[NAME] = '/custom/llama-server';
    expect(isPackagedApp()).toBe(true);
    expect(devOnlyEnv(NAME)).toBeUndefined();
  });

  test('an unset override reads as undefined either way', () => {
    electron.app.isPackaged = true;
    expect(devOnlyEnv(NAME)).toBeUndefined();
  });
});
