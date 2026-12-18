#!/usr/bin/env node
'use strict';

/**
 * electron-builder writes the update feed before Apple notarization. Stapling
 * embeds the ticket into the DMG, changing both its digest and byte count.
 *
 * Usage: node scripts/patch-mac-updater-metadata.js --dmg=<path> --yml=<path>
 */

const fs = require('fs');
const crypto = require('crypto');
const path = require('path');

/**
 * Returns true when the DMG digest or size changed.
 * Throws on invalid input (missing file, DMG not referenced in yml).
 */
function patchMacUpdaterMetadata(dmgPath, ymlPath) {
  const dmgBasename = path.basename(dmgPath);

  const dmgBuf = fs.readFileSync(dmgPath);
  const newSha512 = crypto.createHash('sha512').update(dmgBuf).digest('base64');

  const yml = fs.readFileSync(ymlPath, 'utf8');
  const matchesDmg = (url) => url?.trim().replace(/^['"]|['"]$/g, '') === dmgBasename;
  const isPrimary = matchesDmg(yml.match(/^path:(.*)$/m)?.[1]);
  let inDmg = false;
  let foundDigest = false;

  // Only edit the matching files entry. Two artifacts can have the same
  // pre-staple size, and the top-level fields normally describe the ZIP.
  const patched = yml
    .split('\n')
    .map((line) => {
      if (/^\S/.test(line)) inDmg = false;
      const entry = line.match(/^\s*-\s+url:(.*)/);
      if (entry) inDmg = matchesDmg(entry[1]);
      const field = line.match(/^(\s*)(sha512|size):\s*(\S+)/);
      if (!field || !(field[1] ? inDmg : isPrimary)) return line;
      const isDigest = field[2] === 'sha512';
      if (isDigest && inDmg) foundDigest = true;
      return line.replace(field[3], isDigest ? newSha512 : String(dmgBuf.length));
    })
    .join('\n');

  if (!foundDigest) {
    throw new Error(`Cannot find sha512 for ${dmgBasename} in ${path.basename(ymlPath)}`);
  }
  if (patched === yml) return false;
  fs.writeFileSync(ymlPath, patched, 'utf8');
  return true;
}

module.exports = { patchMacUpdaterMetadata };

if (require.main === module) {
  const args = {};
  for (const arg of process.argv.slice(2)) {
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    const k = arg.slice(2, eq === -1 ? undefined : eq);
    const v = eq === -1 ? true : arg.slice(eq + 1);
    args[k] = v;
  }

  if (!args.dmg || !args.yml) {
    console.error('patch-mac-updater-metadata: Usage: --dmg=<path> --yml=<path>');
    process.exit(1);
  }

  const dmgPath = path.resolve(String(args.dmg));
  const ymlPath = path.resolve(String(args.yml));

  if (!fs.existsSync(dmgPath)) {
    console.error(`patch-mac-updater-metadata: DMG not found: ${dmgPath}`);
    process.exit(1);
  }
  if (!fs.existsSync(ymlPath)) {
    console.error(`patch-mac-updater-metadata: YML not found: ${ymlPath}`);
    process.exit(1);
  }

  try {
    const updated = patchMacUpdaterMetadata(dmgPath, ymlPath);
    const dmgBasename = path.basename(dmgPath);
    const ymlBasename = path.basename(ymlPath);
    if (updated) {
      console.log(`Patched ${ymlBasename}: digest and size updated for ${dmgBasename}`);
    } else {
      console.log(`Metadata already current for ${dmgBasename}`);
    }
  } catch (err) {
    console.error(`patch-mac-updater-metadata: ${err.message}`);
    process.exit(1);
  }
}
