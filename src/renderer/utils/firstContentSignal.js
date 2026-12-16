// @ts-check
/**
 * Startup handshake between the boot script (index.js) and the first real
 * screen. The branded splash used to fade on a fixed timer after React's
 * first render — but that render is only the shell plus a Suspense
 * fallback while the phase/dashboard chunks load, so the splash faded over
 * a second "Preparing your workspace..." spinner and both showed at once.
 * The splash now waits for this signal, which FirstContentSignal fires
 * from inside the same Suspense boundary as the first screen (it commits
 * only when that screen's code has loaded).
 */

/** @type {() => void} */
let resolveReady = () => {};
/** @type {Promise<void>} */
const ready = new Promise((resolve) => {
  resolveReady = () => resolve();
});

/** Called once the first real screen has committed. Idempotent. */
export function markFirstContentReady() {
  resolveReady();
}

/**
 * Resolves when the first screen is ready, or after `timeoutMs` so a slow
 * or failed chunk load never strands the user on the splash.
 *
 * @param {number} timeoutMs
 * @returns {Promise<void>}
 */
export function whenFirstContentReady(timeoutMs) {
  /** @type {Promise<void>} */
  const timeout = new Promise((resolve) => {
    setTimeout(resolve, timeoutMs);
  });
  return Promise.race([ready, timeout]);
}
