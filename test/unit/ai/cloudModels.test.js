/**
 * @jest-environment node
 */
const {
  ANTHROPIC_MODELS,
  OPENAI_MODELS,
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_OPENAI_MODEL,
  priceFor,
  isOpenAiEndpoint,
  replacementForRetired
} = require('../../../src/shared/cloudModels');
const {
  defaultAiSettings,
  sanitizeAiSettings
} = require('../../../src/main/services/ai/aiSettings');
const { CostTracker } = require('../../../src/main/services/ai/costTracker');
const {
  OpenAICompatibleProvider
} = require('../../../src/main/services/ai/providers/OpenAICompatibleProvider');

const OPENAI = 'https://api.openai.com/v1';

async function sentBody(model, baseUrl, options = {}) {
  const fetchFn = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content: 'ok' } }] })
  });
  const provider = new OpenAICompatibleProvider({ getKey: () => 'sk-x', model, baseUrl, fetchFn });
  await provider.analyze('hello', options);
  return JSON.parse(fetchFn.mock.calls[0][1].body);
}

describe('cloud model list', () => {
  test('every offered model and default has a price', () => {
    for (const { value } of [...ANTHROPIC_MODELS, ...OPENAI_MODELS]) {
      expect(priceFor(value)).toEqual({ input: expect.any(Number), output: expect.any(Number) });
    }
    expect(ANTHROPIC_MODELS.map((m) => m.value)).toContain(DEFAULT_ANTHROPIC_MODEL);
    expect(OPENAI_MODELS.map((m) => m.value)).toContain(DEFAULT_OPENAI_MODEL);
  });

  test('no default or offered model is one the provider is shutting down', () => {
    for (const { value } of OPENAI_MODELS) expect(replacementForRetired(value)).toBeNull();
    expect(defaultAiSettings().providers.openaiCompatible.model).toBe(DEFAULT_OPENAI_MODEL);
    expect(defaultAiSettings().providers.anthropic.model).toBe(DEFAULT_ANTHROPIC_MODEL);
  });

  test.each([
    [OPENAI, true],
    ['https://eu.api.openai.com/v1', true],
    ['https://openrouter.ai/api/v1', false],
    ['https://api.openai.com.example.test/v1', false],
    ['http://localhost:11434/v1', false],
    ['not a url', false],
    [undefined, false]
  ])('isOpenAiEndpoint(%s) is %s', (url, expected) => {
    expect(isOpenAiEndpoint(url)).toBe(expected);
  });
});

describe('prices', () => {
  const cost = (provider, model, inputTokens, outputTokens) =>
    CostTracker.estimateCost({ provider, model, inputTokens, outputTokens });

  test('a long prompt costs the higher rate for the whole request', () => {
    expect(cost('anthropic', 'claude-haiku-5-5', 100_000, 0)).toBeCloseTo(0.01, 6);
    expect(cost('anthropic', 'claude-haiku-5-5', 200_000, 100_000)).toBeCloseTo(0.1 + 0.25, 6);
    expect(cost('openaiCompatible', 'gpt-6-luna', 272_000, 0)).toBeCloseTo(0.0272, 6);
    expect(cost('openaiCompatible', 'gpt-6-luna', 300_000, 100_000)).toBeCloseTo(0.06 + 0.075, 6);
  });

  test('an unlisted model keeps the high estimate, including object property names', () => {
    expect(cost('openaiCompatible', 'some-new-model', 1_000_000, 0)).toBe(15);
    expect(cost('openaiCompatible', 'constructor', 1_000_000, 0)).toBe(15);
  });
});

describe('a saved model OpenAI is shutting down', () => {
  const load = (model, baseUrl) => {
    const settings = defaultAiSettings();
    Object.assign(settings.providers.openaiCompatible, { enabled: true, model, baseUrl });
    return sanitizeAiSettings(settings);
  };

  test.each(['gpt-4o', 'gpt-4o-mini', 'gpt-4o-2024-11-20', ' gpt-4o '])(
    'moves %s to its replacement on OpenAI',
    (model) => {
      const { settings, issues } = load(model, OPENAI);
      expect(settings.providers.openaiCompatible.model).toBe('gpt-6-luna');
      expect(settings.providers.openaiCompatible.enabled).toBe(true);
      expect(issues.join()).toMatch(/shutting down/);
    }
  );

  test('keeps the name at another service, and keeps other models', () => {
    const other = load('gpt-4o', 'https://openrouter.ai/api/v1');
    expect(other.settings.providers.openaiCompatible.model).toBe('gpt-4o');
    expect(other.issues).toEqual([]);
    expect(load('gpt-4.1', OPENAI).settings.providers.openaiCompatible.model).toBe('gpt-4.1');
  });
});

describe('OpenAI request limits', () => {
  test.each(['gpt-6-luna', 'gpt-6.1-terra'])('%s does not think before filing', async (model) => {
    const body = await sentBody(model, OPENAI, { maxTokens: 2048 });
    expect(body).toMatchObject({ max_completion_tokens: 2048, reasoning_effort: 'none' });
    expect(body).not.toHaveProperty('max_tokens');
  });

  test.each(['gpt-6.2-sol', 'gpt-6.3-astra'])(
    '%s, which always thinks, gets room for it on top of the answer',
    async (model) => {
      const body = await sentBody(model, OPENAI, { maxTokens: 2048 });
      expect(body.reasoning_effort).toBe('low');
      expect(body.max_completion_tokens).toBeGreaterThan(2048);
    }
  );

  test('an unlisted OpenAI model gets room but no effort setting it might reject', async () => {
    const body = await sentBody('gpt-7-example', OPENAI, { maxTokens: 2048 });
    expect(body).not.toHaveProperty('reasoning_effort');
    expect(body.max_completion_tokens).toBeGreaterThan(2048);
    const older = await sentBody('gpt-4.1', OPENAI, { maxTokens: 2048 });
    expect(older.max_completion_tokens).toBe(2048);
  });

  test('other services still get max_tokens and nothing new', async () => {
    const body = await sentBody('gpt-6-luna', 'http://localhost:11434/v1', { maxTokens: 2048 });
    expect(body.max_tokens).toBe(2048);
    expect(body).not.toHaveProperty('max_completion_tokens');
    expect(body).not.toHaveProperty('reasoning_effort');
  });
});
