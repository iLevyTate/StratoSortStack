/**
 * @jest-environment node
 */

jest.unmock('fs');

const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

function workflow(file) {
  return yaml.load(
    fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', file), 'utf8')
  );
}

const dist = workflow('manual-dist.yml');
const ffmpeg = workflow('build-ffmpeg-lgpl.yml');
const publish = dist.jobs['publish-release'].steps;
const build = ffmpeg.jobs.build;

// Run only the input checks, before any checkout, build or release steps.
// On Windows use Git's Bash rather than the Windows Subsystem for Linux shim.
const bash =
  process.platform === 'win32'
    ? path.resolve(
        execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(),
        '../../../bin/bash.exe'
      )
    : 'bash';

function validate(step, env) {
  const result = spawnSync(bash, ['--noprofile', '--norc', '-c', step.run], {
    env: { ...process.env, ...env },
    encoding: 'utf8'
  });
  if (result.error) throw result.error;
  return result.status;
}

test('manual build inputs stay outside shell source', () => {
  for (const job of [...Object.values(dist.jobs), ...Object.values(ffmpeg.jobs)]) {
    for (const step of job.steps) {
      expect(step.run || '').not.toMatch(/\${{[^}]*\binputs\b/);
    }
  }
});

test('draft releases preserve package tags and use a single-line title with a tag fallback', () => {
  const step = publish[0];
  expect(step.env).toMatchObject({
    RELEASE_TAG: '${{ inputs.release_tag }}',
    RELEASE_NAME: '${{ inputs.release_name }}'
  });
  const version = require('../package.json').version;
  const tag = 'v' + version;
  expect(validate(step, { RELEASE_TAG: tag, RELEASE_NAME: 'Stack "preview" $5' })).toBe(0);
  expect(validate(step, { RELEASE_TAG: version, RELEASE_NAME: '' })).toBe(0);
  expect(validate(step, { RELEASE_TAG: '', RELEASE_NAME: '' })).toBe(1);
  expect(validate(step, { RELEASE_TAG: tag, RELEASE_NAME: 'first\nsecond' })).toBe(1);
  expect(validate(step, { RELEASE_TAG: tag, RELEASE_NAME: 'first\rsecond' })).toBe(1);
  const release = publish.find((s) => s.uses?.startsWith('softprops/action-gh-release@'));
  expect(release.with).toMatchObject({
    tag_name: '${{ inputs.release_tag }}',
    name: '${{ inputs.release_name || inputs.release_tag }}',
    draft: true
  });
});

test('FFmpeg uses a dotted version for source paths and accepts custom Git tag pins', () => {
  const step = build.steps[0];
  expect(build.env.FFMPEG_VERSION).toBe('${{ inputs.ffmpeg_version }}');
  expect(step.env.RELEASE_TAG).toBe('${{ inputs.release_tag }}');
  const defaults = ffmpeg.on.workflow_dispatch.inputs;
  const check = (version, tag = defaults.release_tag.default) =>
    validate(step, { FFMPEG_VERSION: version, RELEASE_TAG: tag });
  expect(check(defaults.ffmpeg_version.default)).toBe(0);
  expect(check('7.1.2', 'ffmpeg-lgpl-7.1.2')).toBe(0);
  expect(check('8.1', 'pins/ffmpeg-8.1')).toBe(0);
  expect(check('8.1', 'invalid tag')).toBe(1);
  expect(check('7.1/other')).toBe(1);
  expect(check('7..1')).toBe(1);
  expect(check('7.1\n')).toBe(1);
});
