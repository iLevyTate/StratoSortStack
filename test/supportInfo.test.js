const {
  SUPPORT_EMAIL,
  describeWhisperStack,
  buildSupportMailtoUrl,
  buildVersionString
} = require('../src/shared/supportInfo');

describe('supportInfo', () => {
  test('describeWhisperStack reports ready when model is installed but not loaded', () => {
    expect(
      describeWhisperStack({
        whisper: {
          loaded: false,
          modelPresent: true,
          modelFilename: 'ggml-base.en.bin',
          backend: 'unknown',
          resolvedVariant: null
        }
      })
    ).toBe('Ready · ggml-base.en.bin');
  });

  test('describeWhisperStack reports not installed when model file is missing', () => {
    expect(
      describeWhisperStack({
        whisper: {
          loaded: false,
          modelPresent: false,
          backend: 'unknown'
        }
      })
    ).toBe('Not installed');
  });

  test('describeWhisperStack reports loaded variant and backend', () => {
    expect(
      describeWhisperStack({
        whisper: {
          loaded: true,
          backend: 'nvidia',
          resolvedVariant: 'cuda',
          modelFilename: 'ggml-base.en.bin'
        }
      })
    ).toBe('cuda on nvidia · ggml-base.en.bin');
  });

  test('describeWhisperStack handles missing whisper service', () => {
    expect(describeWhisperStack({ reason: 'whisper-service-not-registered' })).toBe(
      'Not initialized yet'
    );
    expect(describeWhisperStack({})).toBe('Unavailable');
  });

  test('buildSupportMailtoUrl targets support email with runtime details', () => {
    const url = buildSupportMailtoUrl({
      appName: 'StratoSort Stack',
      appVersion: '3.1.1',
      platform: 'win32',
      arch: 'x64',
      osRelease: '10.0.26200',
      electronVersion: '41.6.1',
      mediaStack: {
        whisper: {
          loaded: false,
          modelPresent: true,
          modelFilename: 'ggml-base.en.bin',
          backend: 'unknown'
        }
      }
    });

    expect(url.startsWith(`mailto:${SUPPORT_EMAIL}?`)).toBe(true);
    expect(url).toContain('subject=');
    expect(decodeURIComponent(url)).toContain('Whisper: Ready · ggml-base.en.bin');
  });

  test('buildVersionString includes whisper idle status', () => {
    const text = buildVersionString({
      appName: 'StratoSort Stack',
      appVersion: '3.1.1',
      platform: 'win32',
      arch: 'x64',
      mediaStack: {
        whisper: {
          loaded: false,
          modelPresent: true,
          modelFilename: 'ggml-base.en.bin',
          backend: 'unknown'
        }
      }
    });

    expect(text).toContain('Whisper: Ready · ggml-base.en.bin');
  });

  test('commercial license points at the HTTPS buy page and states a price', () => {
    const { COMMERCIAL_LICENSE_URL, COMMERCIAL_PRICE } = require('../src/shared/supportInfo');
    const url = new URL(COMMERCIAL_LICENSE_URL);
    expect(url.protocol).toBe('https:');
    expect(url.hostname).toBe('stratosort.com');
    expect(COMMERCIAL_PRICE).toMatch(/^\$\d+ per seat per year$/);
  });
});
