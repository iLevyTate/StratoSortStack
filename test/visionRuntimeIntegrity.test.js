/**
 * @jest-environment node
 */
/**
 * A runtime downloaded into userData is checked against its kept, pinned
 * archive before every spawn. Real archives and files on disk: the check is
 * only as good as its handling of the actual zip / tar.gz formats.
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const AdmZip = require('adm-zip');
const tar = require('tar');
const {
  verifyExtractedRuntime,
  _resetIntegrityCache
} = require('../src/main/services/visionRuntimeIntegrity');

const sha256 = (filePath) =>
  crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');

describe('verifyExtractedRuntime', () => {
  let root;

  beforeEach(() => {
    _resetIntegrityCache();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'strato-runtime-'));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function makeZipRuntime() {
    const zip = new AdmZip();
    zip.addFile('llama-server.exe', Buffer.from('server-binary'));
    zip.addFile('ggml.dll', Buffer.from('ggml-library'));
    const archivePath = path.join(root, 'llama-bin-win-cpu-x64.zip');
    zip.writeZip(archivePath);
    zip.extractAllTo(root, true);
    return {
      archive: {
        archivePath,
        archiveType: 'zip',
        expectedSha256: sha256(archivePath),
        extractedTo: root
      },
      binaryPath: path.join(root, 'llama-server.exe')
    };
  }

  test('passes when the archive matches its pin and the extracted files match the archive', async () => {
    const { archive, binaryPath } = makeZipRuntime();
    await expect(verifyExtractedRuntime({ archives: [archive], binaryPath })).resolves.toEqual({
      ok: true
    });
  });

  test('refuses a replaced binary, also after a passing check was remembered', async () => {
    const { archive, binaryPath } = makeZipRuntime();
    expect((await verifyExtractedRuntime({ archives: [archive], binaryPath })).ok).toBe(true);

    fs.writeFileSync(binaryPath, 'planted-binary');
    const result = await verifyExtractedRuntime({ archives: [archive], binaryPath });
    expect(result).toEqual({ ok: false, reason: 'extracted file was modified: llama-server.exe' });
  });

  test('refuses a replaced library next to the binary', async () => {
    const { archive, binaryPath } = makeZipRuntime();
    fs.writeFileSync(path.join(root, 'ggml.dll'), 'planted-library');
    const result = await verifyExtractedRuntime({ archives: [archive], binaryPath });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/ggml\.dll/);
  });

  test('refuses when the archive no longer matches its pin, or is gone', async () => {
    const { archive, binaryPath } = makeZipRuntime();
    const repinned = { ...archive, expectedSha256: 'f'.repeat(64) };
    expect((await verifyExtractedRuntime({ archives: [repinned], binaryPath })).reason).toMatch(
      /does not match its pin/
    );
    fs.rmSync(archive.archivePath);
    expect((await verifyExtractedRuntime({ archives: [archive], binaryPath })).reason).toMatch(
      /is missing/
    );
  });

  test('refuses a binary that is not part of the pinned archive', async () => {
    const { archive } = makeZipRuntime();
    const elsewhere = path.join(root, 'other', 'llama-server.exe');
    fs.mkdirSync(path.dirname(elsewhere));
    fs.writeFileSync(elsewhere, 'server-binary');
    const result = await verifyExtractedRuntime({ archives: [archive], binaryPath: elsewhere });
    expect(result).toEqual({
      ok: false,
      reason: 'the runtime binary is not part of a pinned archive'
    });
  });

  test('refuses an archive without a well-formed pin', async () => {
    const { archive, binaryPath } = makeZipRuntime();
    const result = await verifyExtractedRuntime({
      archives: [{ ...archive, expectedSha256: null }],
      binaryPath
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/no pinned digest/);
  });

  test('verifies a tar.gz runtime', async () => {
    const src = path.join(root, 'src');
    fs.mkdirSync(path.join(src, 'build', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(src, 'build', 'bin', 'llama-server'), 'server-binary');
    fs.writeFileSync(path.join(src, 'build', 'bin', 'libggml.so'), 'ggml-library');
    const archivePath = path.join(root, 'llama-bin-ubuntu-x64.tar.gz');
    await tar.c({ gzip: true, file: archivePath, cwd: src }, ['build']);
    const extractedTo = path.join(root, 'runtime');
    fs.mkdirSync(extractedTo);
    await tar.x({ file: archivePath, cwd: extractedTo });
    const archive = {
      archivePath,
      archiveType: 'tar.gz',
      expectedSha256: sha256(archivePath),
      extractedTo
    };
    const binaryPath = path.join(extractedTo, 'build', 'bin', 'llama-server');

    expect(await verifyExtractedRuntime({ archives: [archive], binaryPath })).toEqual({ ok: true });
    fs.writeFileSync(path.join(extractedTo, 'build', 'bin', 'libggml.so'), 'planted');
    expect((await verifyExtractedRuntime({ archives: [archive], binaryPath })).ok).toBe(false);
  });
});
