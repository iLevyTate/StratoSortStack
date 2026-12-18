// @ts-check
/**
 * Whether the services the window reads at startup (analysis history, undo,
 * suggestions, the processing queue) are attached yet.
 *
 * The window opens before coordinated startup loads the AI model and
 * initializes ServiceIntegration (14-20 s on a laptop GPU, up to the 180 s
 * hard cap). Until then those IPC handlers answer with a fallback (an empty
 * list, empty undo history, a bare `{ success: true }`) that reads exactly
 * like real "nothing here" data, and screens that asked once at mount kept it
 * for the whole session. SYSTEM.WAIT_FOR_SERVICES lets them wait instead.
 *
 * The state moves once, from 'starting' to 'ready' or 'failed', and never
 * back: a failed startup needs a restart.
 */

/** @typedef {'starting' | 'ready' | 'failed'} ServicesState */

/** @type {ServicesState} */
let state = 'starting';
/** @type {(value: ServicesState) => void} */
let settle = () => {};
/** @type {Promise<ServicesState>} */
let settled = new Promise((resolve) => {
  settle = resolve;
});

/** @param {ServicesState} next */
function transition(next) {
  if (state !== 'starting') return;
  state = next;
  settle(next);
}

/** ServiceIntegration finished initializing; its services are attached. */
function markServicesReady() {
  transition('ready');
}

/** Startup failed, was aborted, or the app is running in degraded mode. */
function markServicesFailed() {
  transition('failed');
}

/** @returns {ServicesState} */
function getServicesState() {
  return state;
}

/**
 * Resolves with 'ready' or 'failed' once startup settles (at once if it has).
 * @returns {Promise<ServicesState>}
 */
function whenServicesSettled() {
  return settled;
}

/** Tests only: back to 'starting'. */
function _resetServicesReadinessForTests() {
  state = 'starting';
  settled = new Promise((resolve) => {
    settle = resolve;
  });
}

module.exports = {
  markServicesReady,
  markServicesFailed,
  getServicesState,
  whenServicesSettled,
  _resetServicesReadinessForTests
};
