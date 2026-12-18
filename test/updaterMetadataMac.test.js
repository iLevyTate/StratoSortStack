const fs = require('fs');
const os = require('os');
const path = require('path');

const { verifyMac } = require('../scripts/verify-updater-metadata');
const { mergeChannelFiles } = require('../scripts/merge-updater-metadata');
const { patchMacUpdaterMetadata } = require('../scripts/patch-mac-updater-metadata');
const { channelFile, writeArtifacts } = require('./utils/updaterMetadataFixtures');

const X64_ZIP = 'StratoSortStack-4.0.2-mac-x64.zip';
const X64_DMG = 'StratoSortStack-4.0.2-mac-x64.dmg';
const ARM64_ZIP = 'StratoSortStack-4.0.2-mac-arm64.zip';
const ARM64_DMG = 'StratoSortStack-4.0.2-mac-arm64.dmg';

describe('verify-updater-metadata (mac)', () => {
  let tempDir;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-updater-meta-mac-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function writeChannel(name, artifacts) {
    fs.writeFileSync(path.join(tempDir, name), channelFile('4.0.2', artifacts));
  }

  test('single-arch build root passes with electron-builder output', () => {
    const artifacts = writeArtifacts(tempDir, { [ARM64_ZIP]: 32, [ARM64_DMG]: 40 });
    writeChannel('latest-mac.yml', artifacts);

    expect(() => verifyMac(tempDir)).not.toThrow();
  });

  test('both stapled disk images retain the correct byte counts after merging feeds', () => {
    const feeds = [
      [X64_ZIP, X64_DMG, 2815],
      [ARM64_ZIP, ARM64_DMG, 2395]
    ].map(([zip, dmg, ticketBytes]) => {
      // Equal initial sizes ensure updating the DMG cannot change the ZIP.
      const files = writeArtifacts(tempDir, { [zip]: 1024, [dmg]: 1024 });
      const label = dmg + '.yml';
      const feed = path.join(tempDir, label);
      const image = path.join(tempDir, dmg);
      writeChannel(label, files);
      fs.appendFileSync(image, Buffer.alloc(ticketBytes, 0x7b));
      expect(patchMacUpdaterMetadata(image, feed)).toBe(true);
      return { label, text: fs.readFileSync(feed, 'utf8') };
    });

    const merged = mergeChannelFiles(feeds);
    const channel = path.join(tempDir, 'latest-mac.yml');
    fs.writeFileSync(channel, merged);
    expect(() => verifyMac(tempDir)).not.toThrow();
    expect(merged.match(/size: 1024/g)).toHaveLength(2);
    expect(merged).toContain('size: 3839');
    expect(merged).toContain('size: 3419');

    // Reproduce stale sizes with valid hashes, as seen in the old feed.
    for (const size of [3839, 3419]) {
      fs.writeFileSync(channel, merged.replace(`size: ${size}`, 'size: 1024'));
      expect(() => verifyMac(tempDir)).toThrow(/size mismatch/);
    }
  });

  test('root with only latest-mac-arm64.yml throws (darwin clients request latest-mac.yml)', () => {
    const artifacts = writeArtifacts(tempDir, { [ARM64_ZIP]: 32, [ARM64_DMG]: 40 });
    writeChannel('latest-mac-arm64.yml', artifacts);

    expect(() => verifyMac(tempDir)).toThrow(/latest-mac-arm64\.yml.*latest-mac\.yml/);
  });

  test('missing latest-mac.yml throws even when no staging files are present', () => {
    writeArtifacts(tempDir, { [ARM64_ZIP]: 32 });

    expect(() => verifyMac(tempDir)).toThrow(/Missing canonical macOS updater metadata/);
  });

  test('merged latest-mac.yml lacking the arm64 zip while arm64 artifacts are present throws', () => {
    const [x64Zip, x64Dmg] = writeArtifacts(tempDir, {
      [X64_ZIP]: 32,
      [X64_DMG]: 40,
      [ARM64_ZIP]: 48,
      [ARM64_DMG]: 56
    });
    writeChannel('latest-mac.yml', [x64Zip, x64Dmg]);

    expect(() => verifyMac(tempDir)).toThrow(/does not reference the macOS arm64 zip/);
  });

  test('merged latest-mac.yml referencing both arch zips passes and is hash-verified', () => {
    const artifacts = writeArtifacts(tempDir, {
      [X64_ZIP]: 32,
      [X64_DMG]: 40,
      [ARM64_ZIP]: 48,
      [ARM64_DMG]: 56
    });
    writeChannel('latest-mac.yml', artifacts);
    expect(() => verifyMac(tempDir)).not.toThrow();

    fs.writeFileSync(path.join(tempDir, ARM64_ZIP), Buffer.alloc(48, 0xff));
    expect(() => verifyMac(tempDir)).toThrow(/sha512 mismatch/);
  });

  test('ignores Linux channel files sharing the publish root', () => {
    const artifacts = writeArtifacts(tempDir, { [ARM64_ZIP]: 32 });
    writeChannel('latest-mac.yml', artifacts);
    fs.writeFileSync(path.join(tempDir, 'latest-linux.yml'), 'version: 4.0.2\n');
    fs.writeFileSync(path.join(tempDir, 'latest-linux-arm64.yml'), 'version: 4.0.2\n');

    expect(() => verifyMac(tempDir)).not.toThrow();
  });
});
