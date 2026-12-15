// @ts-check
'use strict';

const { app } = require('electron');
const { createLogger } = require('../../shared/logger');

const logger = createLogger('PackagedEnv');
/** @type {Set<string>} */
const _warned = new Set();

/** True in an installed (packaged) build; false in dev, tests and workers without `app`. */
function isPackagedApp() {
  try {
    return Boolean(app?.isPackaged);
  } catch {
    return false;
  }
}

/**
 * Read an environment override that may only change behavior in development
 * and tests: one that points the app at an executable or a download source
 * (STRATOSORT_LLAMA_SERVER_PATH, STRATOSORT_FFMPEG_PATH, ...). Anything that
 * can set the environment of an installed app (a shortcut, a launcher, a
 * scheduled task) could otherwise make it run another binary. A packaged
 * build ignores the value and logs that once.
 * @param {string} name
 * @returns {string|undefined}
 */
function devOnlyEnv(name) {
  const value = process.env[name];
  if (value === undefined || !isPackagedApp()) return value;
  if (!_warned.has(name)) {
    _warned.add(name);
    logger.warn(`[PackagedEnv] ${name} is ignored in packaged builds`);
  }
  return undefined;
}

module.exports = { isPackagedApp, devOnlyEnv };
