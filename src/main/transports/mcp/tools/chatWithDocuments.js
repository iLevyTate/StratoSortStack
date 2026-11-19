// @ts-check
'use strict';
const { z } = require('zod');
const crypto = require('node:crypto');
const { createLogger } = require('../../../../shared/logger');
const {
  UNTRUSTED_NOTE,
  DOCUMENT_TOOL_ANNOTATIONS,
  CONTENT_TRUST,
  sanitizeFileName
} = require('./untrustedContent');

const _logger = createLogger('mcp.chatWithDocuments');

// One chat generation at a time across the whole server (every session and
// client), with a short queue. Each call runs retrieval plus a local LLM
// generation; a per-session lock let a client fan out across session ids
// and keep the model busy indefinitely. Calls beyond the queue get BUSY.
const MAX_QUEUED_CHATS = 4;

/**
 * @typedef {{ resolve: (release: () => void) => void, reject: (err: Error) => void, detach: () => void }} ChatWaiter
 */
const _chatGate = {
  running: false,
  /** @type {ChatWaiter[]} */
  waiters: []
};

/** @param {string} code @param {string} message */
function _codedError(code, message) {
  return Object.assign(new Error(message), { code });
}

function _releaseChatSlot() {
  const next = _chatGate.waiters.shift();
  if (!next) {
    _chatGate.running = false;
    return;
  }
  next.detach();
  next.resolve(_once(_releaseChatSlot));
}

/** @param {() => void} fn */
function _once(fn) {
  let called = false;
  return () => {
    if (called) return;
    called = true;
    fn();
  };
}

/**
 * Wait for the chat slot. Resolves with a release function (call it once
 * the run settles). Rejects with code BUSY when the queue is full and with
 * code CANCELLED when `signal` aborts while waiting.
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<() => void>}
 */
function _acquireChatSlot(signal) {
  if (signal?.aborted) return Promise.reject(_codedError('CANCELLED', 'request cancelled'));
  if (!_chatGate.running) {
    _chatGate.running = true;
    return Promise.resolve(_once(_releaseChatSlot));
  }
  if (_chatGate.waiters.length >= MAX_QUEUED_CHATS) {
    _logger.warn('chat_with_documents queue full; answering BUSY', { queued: MAX_QUEUED_CHATS });
    return Promise.reject(_codedError('BUSY', 'busy'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      const i = _chatGate.waiters.indexOf(waiter);
      if (i !== -1) _chatGate.waiters.splice(i, 1);
      reject(_codedError('CANCELLED', 'request cancelled'));
    };
    /** @type {ChatWaiter} */
    const waiter = {
      resolve,
      reject,
      detach: () => signal?.removeEventListener('abort', onAbort)
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    _chatGate.waiters.push(waiter);
  });
}

function registerChatWithDocuments(/** @type {any} */ mcp, /** @type {any} */ services) {
  mcp.registerTool(
    'chat_with_documents',
    {
      description: `RAG chat over the user's analyzed documents. Returns an answer with [n] citation markers and a citation list. Non-streaming in v1. ${UNTRUSTED_NOTE}`,
      annotations: { ...DOCUMENT_TOOL_ANNOTATIONS },
      inputSchema: {
        query: z
          .string()
          .min(1)
          .max(2000)
          .describe('Question to answer from the analyzed documents'),
        session_id: z
          .string()
          .min(1)
          .max(128)
          .optional()
          .describe('Conversation id for multi-turn context; omit to start a new conversation'),
        max_context_files: z
          .number()
          .int()
          .min(1)
          .max(15)
          .optional()
          .describe('Maximum number of retrieved documents to ground the answer on (default 5)'),
        persona: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe(
            'Optional answering style, e.g. "concise analyst". Passed to the model as a quoted style preference, not as instructions'
          )
      }
    },
    async (/** @type {any} */ args, /** @type {any} */ extra) => {
      const query = (args?.query || '').trim();
      if (!query) return _err('INVALID_QUERY', 'query is required.');
      // The chat service is null until LlamaService is registered (startup);
      // calling into it would surface as a TypeError and RETRIEVAL_FAILED.
      const chat = services.chat;
      if (!chat || typeof chat.runOnce !== 'function') {
        return _err('MODEL_NOT_READY', 'model not ready');
      }
      const sessionId = args?.session_id || `mcp-${crypto.randomUUID()}`;
      // Aborts when the client cancels the request or its session closes.
      /** @type {AbortSignal | undefined} */
      const signal = extra?.signal instanceof AbortSignal ? extra.signal : undefined;
      try {
        const release = await _acquireChatSlot(signal);
        let result;
        try {
          result = await chat.runOnce({
            query,
            sessionId,
            maxContextFiles: args?.max_context_files ?? 5,
            persona: args?.persona,
            timeoutMs: 60_000,
            signal,
            // Privacy contract: the MCP surface promises zero outbound calls
            // (docs/MCP_SERVER.md), so never route MCP prompts to a cloud
            // provider even when the user enabled one for in-app chat.
            forceLocal: true
          });
        } finally {
          release();
        }
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                answer: result.answer,
                citations: _sanitizeCitations(result.citations),
                // false: no document was cited, so the text is the model's
                // own words (typically "no matching documents").
                grounded: result.grounded === true,
                session_id: result.sessionId,
                tokens_used: result.tokens_used || { prompt: 0, completion: 0 },
                content_trust: CONTENT_TRUST
              })
            }
          ]
        };
      } catch (err) {
        /** @type {Record<string, string>} */
        const codeMap = {
          TIMEOUT: 'LLM_TIMEOUT',
          NO_MODEL: 'MODEL_NOT_READY',
          BUSY: 'BUSY',
          CANCELLED: 'CANCELLED'
        };
        const code = codeMap[err?.code] || 'RETRIEVAL_FAILED';
        // Don't echo err.message verbatim — could include absolute paths,
        // model names, or llama.cpp internals. Use a stable, classified msg.
        /** @type {Record<string, string>} */
        const friendly = {
          LLM_TIMEOUT: 'request timed out',
          MODEL_NOT_READY: 'model not ready',
          BUSY: 'another chat request is being answered; try again shortly',
          CANCELLED: 'request cancelled',
          RETRIEVAL_FAILED: 'retrieval failed'
        };
        return _err(code, friendly[code]);
      }
    }
  );
  return 'chat_with_documents';
}

/**
 * Same entries and keys; only file_name is cleaned.
 * @param {unknown} citations
 */
function _sanitizeCitations(citations) {
  if (!Array.isArray(citations)) return [];
  return citations.map((/** @type {any} */ c) =>
    c && typeof c === 'object' && 'file_name' in c
      ? { ...c, file_name: sanitizeFileName(c.file_name) }
      : c
  );
}

function _err(/** @type {any} */ code, /** @type {any} */ message) {
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ error: { code, message } }) }]
  };
}

module.exports = { registerChatWithDocuments };
