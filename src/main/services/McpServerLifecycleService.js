// @ts-check
/**
 * McpServerLifecycleService — manages the local Model Context Protocol
 * server (start/stop, port binding, token persistence).
 *
 * The MCP SDK + @hono/node-server are loaded lazily inside
 * `_startHttpServer` rather than at module top so the whole transitive
 * graph stays out of cold-start when a user never enables MCP. The
 * server token is stored encrypted via `safeStorage` when available,
 * with a plain-file fallback only at first run before encryption is
 * ready; a sidecar marker records which mode was used so a later flip in
 * encryption availability can't misread the file.
 *
 * Port: chosen once per install and saved in `mcp-port.json` next to the
 * token. A new install (no saved port and a freshly created token) picks a
 * random high port so no two installs share a guessable one; an install
 * whose token predates the saved port keeps the old fixed default so the
 * clients it already configured keep working. `STRATOSORT_MCP_PORT`
 * overrides both. When the port is taken by another program the server
 * never moves silently: saved client configs would keep sending the bearer
 * token to whoever holds the port. It rotates the token first, then moves
 * to a new random port and sets `notice` in status() so Settings can tell
 * the user to copy the setup again.
 *
 * The user's on/off choice is remembered in `mcp-server.json` next to the
 * token, so a server left on starts again with the app. Only the user's own
 * toggle writes it (`{ remember: true }`); the quit-time disable() leaves it
 * alone. It is kept out of settings.json on purpose: the Settings panel saves
 * its whole form, which would put back the value it loaded when it opened,
 * and a settings file imported from elsewhere must not start a server.
 */
'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const { safeStorage, app } = require('electron');
const { withTimeout } = require('../../shared/promiseUtils');
const { readEncryptionMarker, serializeEncryptionMarker } = require('./encryptionMarker');

const TOKEN_FILENAME = 'mcp-token.bin';
const TOKEN_MARKER_FILENAME = 'mcp-token.enc';
const TOKEN_PATTERN = /^[0-9a-f]{64}$/;
const ENABLED_PREF_FILENAME = 'mcp-server.json';
const PORT_FILENAME = 'mcp-port.json';
// Bounds disable() so a transport close that never settles can't wedge the
// lifecycle mutex for the rest of the process.
const HTTP_CLOSE_TIMEOUT_MS = 10_000;
// The fixed port every install used before ports were chosen per install.
// Still used by installs that configured clients against it.
const DEFAULT_MCP_PORT = 53827;
const MIN_USER_PORT = 1024;
const MAX_USER_PORT = 65535;
// New ports are drawn below every OS ephemeral range (Linux 32768+, Windows
// and macOS 49152+), so an outgoing connection rarely holds one.
const RANDOM_PORT_MIN = 20000;
const RANDOM_PORT_MAX = 32767;
const RANDOM_PORT_ATTEMPTS = 8;
// Bind errors meaning "another program has this port". Windows reports a
// port inside an excluded range (Hyper-V/WSL reservations) as EACCES.
const PORT_TAKEN_CODES = new Set(['EADDRINUSE', 'EACCES']);

function _generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

function _randomPort() {
  return crypto.randomInt(RANDOM_PORT_MIN, RANDOM_PORT_MAX + 1);
}

/**
 * @param {unknown} value
 * @returns {value is number}
 */
function _isUserPort(value) {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_USER_PORT &&
    value <= MAX_USER_PORT
  );
}

/**
 * Write-to-temp then rename, mode 0o600 from creation.
 * @param {string} file
 * @param {Buffer | string} data
 */
async function _writeFileAtomic(file, data) {
  const tempFile = `${file}.tmp`;
  let handle;
  try {
    handle = await fs.promises.open(tempFile, 'w', 0o600);
    await handle.writeFile(data);
    try {
      await handle.sync();
    } catch {
      /* ignore */
    }
    await handle.close();
    handle = null;
    try {
      await fs.promises.chmod(tempFile, 0o600);
    } catch {
      /* Windows: noop */
    }
    await fs.promises.rename(tempFile, file);
  } catch (err) {
    if (handle) await handle.close().catch(() => {});
    await fs.promises.unlink(tempFile).catch(() => {});
    throw err;
  }
}

// Validate STRATOSORT_MCP_PORT instead of `parseInt('80extra', 10) || default`,
// which silently accepted privileged ports (failing later with cryptic
// EACCES) and out-of-range values. We require a strict integer in the
// unprivileged user-port range; anything else is ignored (the saved port is
// used) with a logged warning so operators notice the misconfiguration.
/** @returns {number | null} null when unset or invalid */
function _resolveEnvPort(/** @type {any} */ rawValue, /** @type {any} */ logger) {
  if (rawValue === undefined || rawValue === '') return null;
  const trimmed = String(rawValue).trim();
  if (!/^\d+$/.test(trimmed)) {
    logger?.warn?.('[mcp] STRATOSORT_MCP_PORT is not a number; ignoring it', {
      value: trimmed
    });
    return null;
  }
  const parsed = Number(trimmed);
  if (!_isUserPort(parsed)) {
    logger?.warn?.('[mcp] STRATOSORT_MCP_PORT out of range; ignoring it', {
      value: trimmed,
      min: MIN_USER_PORT,
      max: MAX_USER_PORT
    });
    return null;
  }
  return parsed;
}

class McpServerLifecycleService extends EventEmitter {
  /** @param {{ services?: any, logger?: any }} [deps] */
  constructor({ services, logger } = {}) {
    super();
    this._services = services || {};
    this._logger = logger || console;
    this._status = 'stopped';
    /** @type {number|null} */
    this._port = null;
    /** @type {string|null} */
    this._token = null;
    // Set by _loadOrCreateToken: true when no usable token existed, so no
    // client can hold a working config yet.
    this._tokenIsNew = false;
    // Something the user must act on that happened without them asking (the
    // port was taken, so the token was replaced and the port moved). Shown
    // in Settings until the user turns the server off.
    /** @type {string|null} */
    this._notice = null;
    /** @type {any} */
    this._httpHandle = null;
    /** @type {string[]} */
    this._toolNames = [];
    // Tracks "user wants this on" — set by enable(), cleared by disable().
    // Replaces the previous design that read from a hardcoded settings stub.
    this._enabled = false;
    // Single-flight mutex for enable()/disable(). Without this, a rapid UI
    // toggle (disable mid-await + concurrent enable) lets disable's
    // post-await `_httpHandle = null` overwrite the freshly-bound handle
    // from the parallel enable, leaking the new server. .then(t,t) keeps
    // the chain alive across rejections.
    this._lifecycleMutex = Promise.resolve();
  }

  status() {
    return {
      status: this._status,
      port: this._port,
      enabled: this._enabled,
      notice: this._notice
    };
  }

  // Run a state-mutating lifecycle op through the single-flight mutex so
  // enable()/disable() can't interleave their state writes.
  _runLifecycle(/** @type {any} */ op) {
    const next = this._lifecycleMutex.then(op, op);
    this._lifecycleMutex = next.catch(() => {});
    return next;
  }

  /**
   * @param {{ remember?: boolean }} [options] remember: save "on" so the
   *   server starts with the app next time (the user's own toggle). Saved
   *   only after the server is actually running.
   */
  async enable({ remember = false } = {}) {
    return this._runLifecycle(async () => {
      this._enabled = true;
      if (this._status === 'running') {
        if (remember) await this._saveEnabledPreference(true);
        return { port: this._port, token: this._token };
      }
      this._status = 'starting';
      this._emitStatus();
      try {
        this._token = await this._loadOrCreateToken();
        this._httpHandle = await this._bindServer();
        this._port = this._httpHandle.port;
        this._toolNames = Array.isArray(this._httpHandle.toolNames)
          ? this._httpHandle.toolNames
          : [];
        this._status = 'running';
        this._emitStatus();
      } catch (err) {
        this._status = 'error';
        this._lastError = err.message;
        this._emitStatus();
        throw err;
      }
      if (remember) await this._saveEnabledPreference(true);
      return { port: this._port, token: this._token };
    });
  }

  /**
   * @param {{ remember?: boolean }} [options] remember: save "off" (the
   *   user's own toggle). The quit-time call omits it so a server left on
   *   starts again next launch. Saved before closing, so a failed close
   *   still keeps the user's choice.
   */
  async disable({ remember = false } = {}) {
    return this._runLifecycle(async () => {
      this._enabled = false;
      if (remember) {
        // The user turned it off on purpose, from the screen showing the notice.
        this._notice = null;
        await this._saveEnabledPreference(false);
      }
      let closeError = null;
      if (this._httpHandle?.close) {
        try {
          await withTimeout(
            Promise.resolve(this._httpHandle.close()),
            HTTP_CLOSE_TIMEOUT_MS,
            'mcp:httpHandle.close'
          );
        } catch (err) {
          closeError = err;
          this._logger?.warn?.('[mcp] error closing HTTP handle', { error: err?.message });
        }
      }
      this._httpHandle = null;
      this._port = null;
      this._toolNames = [];
      // If close() rejected, the port may still be bound — surface that to
      // the renderer instead of pretending the stop was clean. Without this
      // the UI shows a stopped indicator while the socket is actually still
      // open.
      if (closeError) {
        this._status = 'error';
        this._lastError = closeError.message || 'Failed to close MCP transport';
        this._emitStatus();
        throw closeError;
      }
      this._status = 'stopped';
      this._lastError = null;
      this._emitStatus();
    });
  }

  // Runs through the lifecycle mutex so a rotation can't interleave with an
  // enable()/disable() that is swapping the HTTP handle underneath it.
  async rotateToken() {
    return this._runLifecycle(async () => {
      await this._rotateTokenUnlocked();
      this._emitStatus();
      return { token: this._token };
    });
  }

  /**
   * Caller must hold the lifecycle mutex.
   *
   * Persist BEFORE assigning this._token so the auth middleware (which reads
   * getToken() per request) never accepts a token that isn't yet durable.
   * Assigning first and reverting on persist failure locked out any client
   * that authenticated with the unconfirmed token in between.
   *
   * Every request is re-checked against getToken(), but a session (and its
   * open SSE stream) set up with the old token would stay attached, so all
   * sessions are closed once the new token is live.
   */
  async _rotateTokenUnlocked() {
    const next = _generateToken();
    try {
      await this._persistToken(next);
    } catch (err) {
      this._logger?.warn?.('[mcp] token rotation persist failed; current token unchanged', {
        error: err?.message
      });
      throw err;
    }
    this._token = next;
    if (typeof this._httpHandle?.closeAllSessions === 'function') {
      try {
        await this._httpHandle.closeAllSessions();
      } catch (err) {
        this._logger?.warn?.('[mcp] could not close sessions after token rotation', {
          error: err?.message
        });
      }
    }
  }

  // Public accessor for { port, token }. The previous _currentRuntime() name
  // signaled "private" via the underscore but was called from IPC; that
  // contract was leaky (and any future caller could forget to mask the
  // returned token). This method preserves the same return shape so external
  // callers keep their masking logic at the boundary.
  getRuntime() {
    return { port: this._port, token: this._token };
  }

  getToolNames() {
    return this._toolNames;
  }

  /**
   * Whether the user left the server on. Missing, unreadable or hand-edited
   * files read as off: starting a listening server is opt-in only.
   * @returns {Promise<boolean>}
   */
  async getRememberedEnabled() {
    const file = path.join(app.getPath('userData'), ENABLED_PREF_FILENAME);
    let raw;
    try {
      raw = await fs.promises.readFile(file, 'utf8');
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        this._logger?.warn?.('[mcp] could not read the saved on/off choice', {
          error: err?.message
        });
      }
      return false;
    }
    try {
      return JSON.parse(String(raw))?.enabled === true;
    } catch {
      this._logger?.warn?.('[mcp] saved on/off choice is damaged; treating as off');
      return false;
    }
  }

  /**
   * Best-effort: a failed write must not undo a working enable/disable.
   * @param {boolean} enabled
   */
  async _saveEnabledPreference(enabled) {
    try {
      const dir = app.getPath('userData');
      await fs.promises.mkdir(dir, { recursive: true });
      await _writeFileAtomic(path.join(dir, ENABLED_PREF_FILENAME), JSON.stringify({ enabled }));
    } catch (err) {
      this._logger?.warn?.('[mcp] could not save the on/off choice', {
        enabled,
        error: err?.message
      });
    }
  }

  // Back-compat alias.
  _currentRuntime() {
    return this.getRuntime();
  }

  /**
   * The token is rotatable, not user data: any unreadable or malformed
   * stored token is replaced rather than surfaced as a permanent enable()
   * failure. A plaintext token is re-persisted encrypted once safeStorage
   * becomes available.
   */
  async _loadOrCreateToken() {
    const dir = app.getPath('userData');
    this._tokenIsNew = false;
    let buf;
    try {
      buf = await fs.promises.readFile(path.join(dir, TOKEN_FILENAME));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      this._tokenIsNew = true;
      return this._createToken();
    }
    const stored = await this._decodeStoredToken(buf, dir);
    if (!stored) {
      this._tokenIsNew = true;
      return this._createToken();
    }
    if (!stored.encrypted && safeStorage.isEncryptionAvailable()) {
      await this._persistToken(stored.token).catch((/** @type {any} */ err) => {
        this._logger?.warn?.('[mcp] failed to re-encrypt plaintext token', {
          error: err?.message
        });
      });
    }
    return stored.token;
  }

  /**
   * @param {Buffer} buf
   * @param {string} dir
   * @returns {Promise<{ token: string, encrypted: boolean } | null>} null when
   *   the stored token cannot be trusted and must be regenerated.
   */
  async _decodeStoredToken(buf, dir) {
    try {
      const marker = await readEncryptionMarker(path.join(dir, TOKEN_MARKER_FILENAME));
      const encryptionAvailable = safeStorage.isEncryptionAvailable();
      // Legacy files predate the marker; fall back to the current availability.
      const encrypted = marker ? marker === 'safeStorage' : encryptionAvailable;
      if (encrypted && !encryptionAvailable) {
        throw new Error('token is encrypted but safeStorage is unavailable');
      }
      const token = encrypted ? safeStorage.decryptString(buf) : buf.toString('utf8');
      if (!TOKEN_PATTERN.test(token)) throw new Error('stored token is malformed');
      return { token, encrypted };
    } catch (err) {
      this._logger?.warn?.('[mcp] stored token unusable; generating a new one', {
        error: err?.message
      });
      return null;
    }
  }

  async _createToken() {
    const fresh = _generateToken();
    await this._persistToken(fresh);
    return fresh;
  }

  async _persistToken(/** @type {any} */ token) {
    const dir = app.getPath('userData');
    await fs.promises.mkdir(dir, { recursive: true });
    const encryptionAvailable = safeStorage.isEncryptionAvailable();
    if (!encryptionAvailable) {
      // The MCP token grants full access to all MCP tools. Storing it
      // plaintext is preferable to refusing to enable MCP entirely (the user
      // explicitly opted in by enabling the server), but we surface the
      // condition in logs so it's auditable.
      this._logger?.warn?.('[mcp] safeStorage unavailable; token stored unprotected');
    }
    const data = encryptionAvailable
      ? safeStorage.encryptString(token)
      : Buffer.from(token, 'utf8');
    await _writeFileAtomic(path.join(dir, TOKEN_FILENAME), data);
    await _writeFileAtomic(
      path.join(dir, TOKEN_MARKER_FILENAME),
      serializeEncryptionMarker(encryptionAvailable)
    );
  }

  _emitStatus() {
    this.emit('status-changed', this.status());
  }

  /** @returns {Promise<number | null>} */
  async _readSavedPort() {
    let raw;
    try {
      raw = await fs.promises.readFile(path.join(app.getPath('userData'), PORT_FILENAME), 'utf8');
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        this._logger?.warn?.('[mcp] could not read the saved port', { error: err?.message });
      }
      return null;
    }
    try {
      const port = JSON.parse(String(raw))?.port;
      return _isUserPort(port) ? port : null;
    } catch {
      this._logger?.warn?.('[mcp] saved port is damaged; ignoring it');
      return null;
    }
  }

  /**
   * Best-effort: the server is already running on this port.
   * @param {number} port
   */
  async _savePort(port) {
    try {
      const dir = app.getPath('userData');
      await fs.promises.mkdir(dir, { recursive: true });
      await _writeFileAtomic(path.join(dir, PORT_FILENAME), JSON.stringify({ port }));
    } catch (err) {
      this._logger?.warn?.('[mcp] could not save the port', { port, error: err?.message });
    }
  }

  /**
   * Which port to bind, and whether a client may already be configured for
   * it. Runs after _loadOrCreateToken, whose _tokenIsNew it reads: a token
   * created just now means no client holds a working config yet.
   * @returns {Promise<{ port: number, fromEnv: boolean, configured: boolean }>}
   */
  async _choosePort() {
    const configured = !this._tokenIsNew;
    const envPort = _resolveEnvPort(process.env.STRATOSORT_MCP_PORT, this._logger);
    if (envPort !== null) return { port: envPort, fromEnv: true, configured };
    const saved = await this._readSavedPort();
    if (saved !== null) return { port: saved, fromEnv: false, configured };
    // A token older than the saved port was set up against the old fixed
    // default; keep it so those clients keep working.
    if (configured) return { port: DEFAULT_MCP_PORT, fromEnv: false, configured };
    return { port: _randomPort(), fromEnv: false, configured };
  }

  /**
   * Bind the server. Caller must hold the lifecycle mutex.
   *
   * A taken port that a client may already be configured for is never
   * swapped silently: the token is rotated first, so the token those configs
   * carry is worthless to whichever program holds the port, and a notice
   * tells the user to copy the setup again.
   */
  async _bindServer() {
    const choice = await this._choosePort();
    let handle;
    try {
      handle = await this._startHttpServer(choice.port);
    } catch (err) {
      if (!PORT_TAKEN_CODES.has(err?.code)) throw err;
      if (choice.configured) {
        this._logger?.warn?.('[mcp] port in use by another program; replacing the token', {
          port: choice.port,
          code: err.code
        });
        await this._rotateTokenUnlocked();
      }
      handle = await this._startOnRandomPort(err);
      if (choice.configured) {
        this._notice =
          `Port ${choice.port} was in use by another program, so StratoSort moved the server ` +
          `to port ${handle.port} and made a new access token. Copy the setup into your MCP ` +
          'apps again.';
      }
    }
    // STRATOSORT_MCP_PORT is the operator's choice; it is not saved.
    if (!choice.fromEnv) await this._savePort(handle.port);
    return handle;
  }

  /** @param {any} firstError rethrown when every attempt hits a taken port */
  async _startOnRandomPort(firstError) {
    let lastError = firstError;
    for (let attempt = 0; attempt < RANDOM_PORT_ATTEMPTS; attempt += 1) {
      try {
        return await this._startHttpServer(_randomPort());
      } catch (err) {
        if (!PORT_TAKEN_CODES.has(err?.code)) throw err;
        lastError = err;
      }
    }
    throw lastError;
  }

  /** @param {number} port */
  async _startHttpServer(port) {
    const { createMcpServer } = require('../transports/mcp');
    return createMcpServer({
      services: this._services,
      getToken: () => this._token,
      port,
      logger: this._logger || null
    });
  }
}

module.exports = {
  McpServerLifecycleService,
  DEFAULT_MCP_PORT,
  RANDOM_PORT_MIN,
  RANDOM_PORT_MAX
};
