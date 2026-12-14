/**
 * sendImagesToCloud: still images go to the cloud Analysis provider instead
 * of the local vision model. Registered on all four settings surfaces like
 * other boolean settings (test/settings-keyset-parity.test.js explains why all
 * four must agree). Off by default: image pixels stay on this computer.
 */
const { DEFAULT_SETTINGS } = require('../src/shared/defaultSettings');
const {
  VALIDATION_RULES,
  validateSettings,
  sanitizeSettings
} = require('../src/shared/settingsValidation');
const { SETTINGS_VALIDATION } = require('../src/shared/securityConfig');
const { settingsSchema } = require('../src/main/ipc/validationSchemas');

describe('sendImagesToCloud setting', () => {
  test('defaults to off', () => {
    expect(DEFAULT_SETTINGS.sendImagesToCloud).toBe(false);
  });

  test('is on the settings import allowlist', () => {
    expect(new Set(SETTINGS_VALIDATION.allowedKeys).has('sendImagesToCloud')).toBe(true);
  });

  test('validates as an optional boolean', () => {
    expect(VALIDATION_RULES.sendImagesToCloud).toEqual({ type: 'boolean', required: false });
    expect(validateSettings({ sendImagesToCloud: true }).valid).toBe(true);
    expect(validateSettings({ sendImagesToCloud: false }).valid).toBe(true);
    expect(validateSettings({ sendImagesToCloud: 'yes' }).valid).toBe(false);
  });

  test('the settings:save schema accepts booleans and rejects strings', () => {
    expect(settingsSchema.safeParse({ sendImagesToCloud: true }).success).toBe(true);
    expect(settingsSchema.safeParse({ sendImagesToCloud: null }).success).toBe(true);
    expect(settingsSchema.safeParse({ sendImagesToCloud: 'yes' }).success).toBe(false);
  });

  // Load and backup restore run sanitizeSettings; a non-boolean must be
  // handled exactly as for the sibling boolean captionVideoKeyframes.
  test.each([true, 'yes', 1, null])(
    'sanitizeSettings treats %p the same as captionVideoKeyframes',
    (value) => {
      const own = sanitizeSettings({ sendImagesToCloud: value });
      const sibling = sanitizeSettings({ captionVideoKeyframes: value });
      expect(Object.hasOwn(own, 'sendImagesToCloud')).toBe(
        Object.hasOwn(sibling, 'captionVideoKeyframes')
      );
      expect(own.sendImagesToCloud).toEqual(sibling.captionVideoKeyframes);
    }
  );
});
