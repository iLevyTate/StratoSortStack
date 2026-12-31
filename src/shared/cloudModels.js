// @ts-check
'use strict';

/**
 * The cloud models StratoSort offers, what they cost, and which saved ones
 * have to move. The settings screen, the defaults and the spend cap all read
 * this list, so a model cannot be offered without a price.
 *
 * Checked against the providers' own pages on 2026-12-31:
 *   https://platform.claude.com/docs/en/about-claude/pricing
 *   https://developers.openai.com/api/docs/pricing
 *   https://developers.openai.com/api/docs/deprecations
 */

/** @typedef {{ input: number, output: number }} Price USD per 1M tokens */
/** @typedef {Price & { long?: Price & { over: number } }} ModelPrice */

// The filing results were measured on Opus 5.5. Opus 5.6 also requires the
// account to allow 30-day data retention, so it is offered, not the default.
const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5-5';
const DEFAULT_OPENAI_MODEL = 'gpt-6-luna';

const ANTHROPIC_MODELS = Object.freeze([
  {
    value: 'claude-opus-5-6',
    label: 'Claude Opus 5.6 (newest, 30-day data retention, ~$4/M input)'
  },
  { value: 'claude-opus-5-5', label: 'Claude Opus 5.5 (recommended, ~$4/M input)' },
  { value: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6 (balanced, ~$2/M input)' },
  { value: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (previous Sonnet, ~$2/M input)' },
  { value: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (fastest, ~$0.10/M input)' }
]);

const OPENAI_MODELS = Object.freeze([
  { value: 'gpt-6-luna', label: 'GPT-6 Luna (lowest cost, ~$0.10/M input)' },
  { value: 'gpt-6.1-terra', label: 'GPT-6.1 Terra (fast, ~$1/M input)' },
  { value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol (balanced, ~$2/M input)' },
  { value: 'gpt-6.3-astra', label: 'GPT-6.3 Astra (most capable, ~$8/M input)' }
]);

/**
 * OpenAI bills a prompt over 272K tokens at 2x input and 1.5x output.
 * @param {number} input
 * @param {number} output
 * @returns {ModelPrice}
 */
const gpt6 = (input, output) => ({
  input,
  output,
  long: { over: 272_000, input: input * 2, output: output * 1.5 }
});

// Models no longer offered stay here so a saved setting still prices right.
/** @type {Map<string, ModelPrice>} */
const PRICES = new Map([
  ['claude-opus-5-6', { input: 4, output: 20 }],
  ['claude-opus-5-5', { input: 4, output: 20 }],
  ['claude-sonnet-5-6', { input: 2, output: 10 }],
  ['claude-sonnet-5-5', { input: 2, output: 10 }],
  [
    'claude-haiku-5-5',
    { input: 0.1, output: 0.5, long: { over: 100_000, input: 0.5, output: 2.5 } }
  ],
  ['claude-opus-4-7', { input: 5, output: 25 }],
  ['claude-sonnet-4-6', { input: 3, output: 15 }],
  ['claude-haiku-4-5', { input: 1, output: 5 }],
  ['gpt-6-luna', gpt6(0.1, 0.5)],
  ['gpt-6.1-terra', gpt6(1, 5)],
  ['gpt-6.2-sol', gpt6(2, 10)],
  ['gpt-6.3-astra', gpt6(8, 40)],
  ['gpt-4o', { input: 2.5, output: 10 }],
  ['gpt-4o-mini', { input: 0.15, output: 0.6 }]
]);

// OpenAI turns these off on 2027-01-14 and names gpt-6-luna as the replacement.
const RETIRED_OPENAI_MODELS = new Map(
  ['gpt-4o', 'gpt-4o-2024-08-06', 'gpt-4o-2024-11-20', 'gpt-4o-mini', 'gpt-4o-mini-2024-07-18'].map(
    (id) => [id, 'gpt-6-luna']
  )
);

/**
 * What one request costs per 1M tokens, or null when the model is not listed.
 * @param {string} model
 * @param {number} [inputTokens] size of this request's prompt
 * @returns {Price | null}
 */
function priceFor(model, inputTokens = 0) {
  const price = PRICES.get(model);
  if (!price) return null;
  const { input, output } = price.long && inputTokens > price.long.over ? price.long : price;
  return { input, output };
}

/**
 * True for OpenAI's own service, including its regional addresses.
 * @param {unknown} baseUrl
 * @returns {boolean}
 */
function isOpenAiEndpoint(baseUrl) {
  if (typeof baseUrl !== 'string') return false;
  try {
    const { hostname } = new URL(baseUrl);
    return hostname === 'api.openai.com' || hostname.endsWith('.api.openai.com');
  } catch {
    return false;
  }
}

/**
 * The model to use instead of one OpenAI is shutting down, or null.
 * @param {unknown} model
 * @returns {string | null}
 */
function replacementForRetired(model) {
  return (typeof model === 'string' && RETIRED_OPENAI_MODELS.get(model.trim())) || null;
}

module.exports = {
  ANTHROPIC_MODELS,
  OPENAI_MODELS,
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_OPENAI_MODEL,
  priceFor,
  isOpenAiEndpoint,
  replacementForRetired
};
