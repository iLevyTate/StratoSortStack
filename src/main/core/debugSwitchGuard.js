// @ts-check
'use strict';

/**
 * Refuse to run a packaged build that was launched with a debugging switch.
 *
 * `--remote-debugging-port` / `--remote-debugging-pipe` open the Chrome
 * DevTools Protocol on every renderer, so any local process (or a shortcut
 * someone edited) could read documents, settings and the chat on screen and
 * drive IPC as the app. The Node inspector switches are already ignored by
 * the `enableNodeCliInspectArguments` fuse; they are listed too so a build
 * with that fuse flipped still refuses them. `--js-flags` passes raw flags to
 * V8. None of these is needed by a user, so a packaged app exits instead.
 * Development and test runs (unpackaged) are unaffected.
 */
const BLOCKED_DEBUG_SWITCHES = Object.freeze([
  'remote-debugging-port',
  'remote-debugging-pipe',
  'inspect',
  'inspect-brk',
  'inspect-port',
  'js-flags'
]);

/**
 * The first blocked switch present on the command line, or null. Checks
 * Chromium's parsed command line and the raw argv, so a switch Chromium did
 * not register (a Node-only flag) is still caught.
 * @param {{ hasSwitch: (name: string) => boolean } | null | undefined} commandLine
 * @param {readonly string[]} [argv]
 * @returns {string|null}
 */
function findBlockedDebugSwitch(commandLine, argv = []) {
  for (const name of BLOCKED_DEBUG_SWITCHES) {
    try {
      if (commandLine?.hasSwitch(name)) return name;
    } catch {
      /* fall through to the argv scan */
    }
    const flag = `--${name}`;
    if (
      argv.some((arg) => typeof arg === 'string' && (arg === flag || arg.startsWith(`${flag}=`)))
    ) {
      return name;
    }
  }
  return null;
}

/**
 * Exit a packaged app launched with a blocked debugging switch. Returns true
 * when it called `app.exit(1)`; the caller must stop starting up.
 * @param {{ isPackaged: boolean, commandLine: { hasSwitch: (name: string) => boolean }, exit: (code?: number) => void }} app
 * @param {{ argv?: readonly string[], log?: (message: string) => void }} [opts]
 * @returns {boolean}
 */
function refusePackagedDebugSwitches(
  app,
  {
    argv = process.argv,
    log = (message) =>
      process.stderr.write(`${message}
`)
  } = {}
) {
  if (!app?.isPackaged) return false;
  const blocked = findBlockedDebugSwitch(app.commandLine, argv);
  if (!blocked) return false;
  log(`[startup] Refusing to start: --${blocked} is not allowed in a packaged build.`);
  app.exit(1);
  return true;
}

module.exports = { BLOCKED_DEBUG_SWITCHES, findBlockedDebugSwitch, refusePackagedDebugSwitches };
