/**
 * @jest-environment node
 *
 * Registering a Smart Folder makes its path a trusted destination for every
 * later move. The bar for registering one is therefore the bar a destination
 * meets, and a folder picked to be scanned is not a folder picked for files.
 */
'use strict';

const policy = require('../src/main/ipc/files/destinationPolicy');

const {
  authorizeSmartFolderRoot,
  isUserChosenLocation,
  rememberUserChosenLocation,
  DESTINATION_ERROR_CODES,
  _resetDestinationPolicyForTests
} = policy;

const POSIX = {
  platform: 'linux',
  home: '/home/example',
  env: {},
  app: {
    isPackaged: true,
    getPath: (name) =>
      name === 'userData' ? '/home/example/.config/StratoSort' : '/home/example/Downloads'
  }
};

function approvingDialog() {
  return { showMessageBox: jest.fn(async () => ({ response: 0 })) };
}

function decliningDialog() {
  return { showMessageBox: jest.fn(async () => ({ response: 1 })) };
}

describe('authorizeSmartFolderRoot', () => {
  beforeEach(() => {
    _resetDestinationPolicyForTests();
  });

  test('a startup folder is refused without a dialog', async () => {
    const dialog = approvingDialog();
    const decision = await authorizeSmartFolderRoot('/home/example/.config/autostart', {
      ...POSIX,
      dialog
    });
    expect(decision).toEqual(
      expect.objectContaining({ allowed: false, errorCode: DESTINATION_ERROR_CODES.AUTOSTART })
    );
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });

  test('a folder picked in a dialog this session needs no prompt', async () => {
    rememberUserChosenLocation('/home/example/Projects/Taxes', 'linux');
    expect(isUserChosenLocation('/home/example/Projects/Taxes', 'linux')).toBe(true);
    expect(isUserChosenLocation('/home/example/Projects', 'linux')).toBe(false);

    const dialog = decliningDialog();
    const decision = await authorizeSmartFolderRoot('/home/example/Projects/Taxes', {
      ...POSIX,
      dialog
    });
    expect(decision).toEqual({ allowed: true, reason: 'session-folder' });
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });

  test('a folder under a known root (Documents, an existing Smart Folder) needs no prompt', async () => {
    const dialog = decliningDialog();
    const underDocuments = await authorizeSmartFolderRoot('/home/example/Documents/Taxes', {
      ...POSIX,
      dialog,
      knownRoots: ['/home/example/Documents', '/mnt/nas/Sorted']
    });
    expect(underDocuments).toEqual({ allowed: true, reason: 'known-root' });
    const underSmartFolder = await authorizeSmartFolderRoot('/mnt/nas/Sorted/2025', {
      ...POSIX,
      dialog,
      knownRoots: ['/home/example/Documents', '/mnt/nas/Sorted']
    });
    expect(underSmartFolder).toEqual({ allowed: true, reason: 'known-root' });
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });

  test('a sibling of a known root is not under it', async () => {
    const dialog = decliningDialog();
    const decision = await authorizeSmartFolderRoot('/home/example/Documents-old', {
      ...POSIX,
      dialog,
      knownRoots: ['/home/example/Documents']
    });
    expect(decision.allowed).toBe(false);
    expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
  });

  test('renaming a Smart Folder beside the one it replaces needs no prompt', async () => {
    const dialog = decliningDialog();
    const decision = await authorizeSmartFolderRoot('/home/example/Projects/Taxes 2025', {
      ...POSIX,
      dialog,
      sourcePath: '/home/example/Projects/Taxes'
    });
    expect(decision).toEqual({ allowed: true, reason: 'same-folder' });
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });

  test('any other folder is put to the user with Smart Folder wording, and a decline is a refusal', async () => {
    const dialog = decliningDialog();
    const decision = await authorizeSmartFolderRoot('/home/example/Projects/Taxes', {
      ...POSIX,
      dialog
    });
    expect(decision).toEqual(
      expect.objectContaining({ allowed: false, errorCode: DESTINATION_ERROR_CODES.NOT_ALLOWED })
    );
    const options = dialog.showMessageBox.mock.calls[0].at(-1);
    expect(options.message).toBe('Use /home/example/Projects/Taxes as a Smart Folder?');
    expect(options.detail).toMatch(/without asking again/);
  });

  test('an approved folder is remembered, so the moves into it that follow need no prompt', async () => {
    const dialog = approvingDialog();
    const decision = await authorizeSmartFolderRoot('/home/example/Projects/Taxes', {
      ...POSIX,
      dialog
    });
    expect(decision).toEqual({ allowed: true, reason: 'confirmed' });
    expect(isUserChosenLocation('/home/example/Projects/Taxes', 'linux')).toBe(true);

    const move = await policy.authorizeDestination('/home/example/Projects/Taxes/w2.pdf', {
      ...POSIX,
      dialog
    });
    expect(move).toEqual({ allowed: true, reason: 'session-folder' });
    expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
  });

  test('a missing path is refused', async () => {
    const decision = await authorizeSmartFolderRoot('', POSIX);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe('missing');
  });
});

// The folder dialog on macOS can return decomposed accents (a + U+0308) while
// the path that reaches the policy has been composed (U+00E4) by
// sanitizeFolderPath. Both name one folder on APFS.
describe('user-chosen locations with accented names', () => {
  beforeEach(() => {
    _resetDestinationPolicyForTests();
  });

  test('a folder picked with decomposed accents is found by its composed path', () => {
    rememberUserChosenLocation('/Volumes/SSD/Vertra\u0308ge', 'darwin');
    expect(isUserChosenLocation('/Volumes/SSD/Vertr\u00e4ge', 'darwin')).toBe(true);
    expect(isUserChosenLocation('/Volumes/SSD/Vertrage', 'darwin')).toBe(false);
  });

  test('on macOS the composed match also ignores case', () => {
    rememberUserChosenLocation('/Users/example/Vertra\u0308ge', 'darwin');
    expect(isUserChosenLocation('/users/example/VERTR\u00c4GE', 'darwin')).toBe(true);
  });

  // NTFS keeps decomposed and composed spellings as two different folders,
  // so approving one must not approve the other.
  test('on Windows only case is ignored, not accent encoding', () => {
    rememberUserChosenLocation('C:\\Users\\example\\Vertra\u0308ge', 'win32');
    expect(isUserChosenLocation('c:\\users\\example\\VERTRA\u0308GE', 'win32')).toBe(true);
    expect(isUserChosenLocation('C:\\Users\\example\\Vertr\u00e4ge', 'win32')).toBe(false);
  });

  test('on Linux neither case nor accent encoding is folded', () => {
    rememberUserChosenLocation('/home/example/Vertra\u0308ge', 'linux');
    expect(isUserChosenLocation('/home/example/Vertra\u0308ge', 'linux')).toBe(true);
    expect(isUserChosenLocation('/home/example/Vertr\u00e4ge', 'linux')).toBe(false);
    expect(isUserChosenLocation('/home/example/vertra\u0308ge', 'linux')).toBe(false);
  });
});
