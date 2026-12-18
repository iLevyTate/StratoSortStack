// @ts-check
/**
 * Wait for the main process to finish starting the services that startup
 * reads depend on (analysis history, undo, suggestions, the ready queue).
 *
 * Until then their IPC handlers answer with fallbacks that look like real
 * empty data: no undo history, an empty history list, a failed ranking. A
 * read made at mount kept that answer for the whole session, so these reads
 * wait here first. Main answers once startup settles (src/main/core/
 * servicesReadiness.js); one request is shared by every caller.
 */

/** @typedef {'ready' | 'failed'} ServicesOutcome */

/** @type {Promise<ServicesOutcome> | null} */
let pending = null;
/** @type {ServicesOutcome | null} */
let known = null;

function getWaitForServices() {
  return /** @type {any} */ (window)?.electronAPI?.system?.waitForServices;
}

/** @returns {Promise<ServicesOutcome>} */
async function askMain() {
  const waitForServices = getWaitForServices();
  // A bridge without the call (an older preload, a test harness) cannot say:
  // proceed as before rather than block the read forever.
  if (typeof waitForServices !== 'function') return 'ready';
  const result = await waitForServices();
  return result?.state === 'ready' ? 'ready' : 'failed';
}

/**
 * Resolves 'ready' once the services are attached, or 'failed' when startup
 * failed or the wait itself failed. Never rejects.
 * @returns {Promise<ServicesOutcome>}
 */
export function whenServicesReady() {
  if (!pending) {
    pending = askMain()
      .catch(() => /** @type {ServicesOutcome} */ ('failed'))
      .then((outcome) => {
        known = outcome;
        return outcome;
      });
  }
  return pending;
}

/**
 * The outcome when it is already known without waiting (answered before, or
 * no bridge to ask), else null. Lets a component render its settled state on
 * the first frame instead of flashing a loading one.
 * @returns {ServicesOutcome | null}
 */
export function peekServicesReady() {
  if (known) return known;
  if (typeof getWaitForServices() !== 'function') return 'ready';
  return null;
}

/** Tests only: forget the shared answer. */
export function _resetServicesReadyForTests() {
  pending = null;
  known = null;
}
