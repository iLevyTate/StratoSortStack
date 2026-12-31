/**
 * Direct unit oracles for chat/CitationExtractor — LLM answer parsing,
 * output clamping, inline-citation reconciliation, and memory formatting
 * extracted from ChatService.
 */

jest.mock('../../src/shared/logger', () => ({
  createLogger: () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn()
  })
}));

const {
  parseResponse,
  clampAnswerText,
  reconcileInlineCitations,
  formatForMemory,
  MAX_ANSWER_ITEM_CHARS
} = require('../../src/main/services/chat/CitationExtractor');

describe('chat/CitationExtractor', () => {
  describe('parseResponse', () => {
    test('parses structured JSON and intersects citations with real sources', () => {
      const raw = JSON.stringify({
        documentAnswer: [
          { text: 'From the report [doc-1] and beyond [doc-9].', citations: ['doc-1', 'doc-9'] }
        ],
        modelAnswer: [{ text: 'General knowledge.' }],
        followUps: ['What changed in Q2?']
      });
      const sources = [{ id: 'doc-1' }, { id: 'doc-2' }];

      const parsed = parseResponse(raw, sources);

      expect(parsed.documentAnswer).toHaveLength(1);
      // Hallucinated doc-9 stripped from citations AND from inline text
      expect(parsed.documentAnswer[0].citations).toEqual(['doc-1']);
      expect(parsed.documentAnswer[0].text).toContain('[doc-1]');
      expect(parsed.documentAnswer[0].text).not.toContain('[doc-9]');
      expect(parsed.followUps).toEqual(['What changed in Q2?']);
    });

    test('falls back to modelAnswer with raw text for non-JSON responses', () => {
      const parsed = parseResponse('plain text answer', []);
      expect(parsed.documentAnswer).toEqual([]);
      expect(parsed.modelAnswer[0].text).toBe('plain text answer');
    });

    const GOOD =
      '{"documentAnswer":[{"text":"The bill is $142.18 [doc-1]","citations":["doc-1"]}],"modelAnswer":[{"text":"Check it."}],"followUps":["More?"]}';
    const SOURCES = [{ id: 'doc-1' }];
    test.each([
      ['a citation before the JSON', 'According to [doc-1], here: ' + GOOD],
      ['quotes inside the text', GOOD.replace('The bill', 'The "City" bill')],
      ['a missing brace', GOOD.replace(']}],"model', ']],"model')],
      ['a missing bracket', GOOD.replace(']}],"model', ']},"model')],
      ['an unquoted citation', GOOD.replace('["doc-1"]', '[doc-1]')],
      ['a bad escape', GOOD.replace('$142', '\\$142')],
      ['a comment', GOOD.replace('"modelAnswer"', '// note\n"modelAnswer"')]
    ])('keeps the answer and hides the code: %s', (_, raw) => {
      const parsed = parseResponse(raw, SOURCES);
      expect(parsed.documentAnswer[0].text).toContain('bill is $142.18');
      expect(parsed.documentAnswer[0].citations).toEqual(['doc-1']);
      expect(JSON.stringify([parsed.documentAnswer[0].text, parsed.modelAnswer])).not.toMatch(
        /documentAnswer|modelAnswer|citations/
      );
    });

    test.each([
      ['cut off', 'see [doc-1] {"documentAnswer":[{"text":"Costs $14'],
      [
        'closed too early',
        '{"documentAnswer":[{"text":"It is $142.18" [doc-1], "citations":["doc-1"]}'
      ],
      ['single quotes', GOOD.replace(/"/g, "'")]
    ])('never shows the code of a reply it cannot read: %s', (_, raw) => {
      const parsed = parseResponse(raw, SOURCES);
      const shown = [...parsed.documentAnswer, ...parsed.modelAnswer].map((i) => i.text).join(' ');
      expect(shown).not.toMatch(/[{}]|documentAnswer|citations/);
    });

    test('prose that mentions the field names is shown as written', () => {
      const text = 'Two fields. documentAnswer: claims backed by files. modelAnswer: the rest.';
      expect(parseResponse(text, []).modelAnswer[0].text).toBe(text);
    });

    test('display-only notices stay out of the conversation history', () => {
      const text = formatForMemory({
        documentAnswer: [{ text: 'Answer' }],
        modelAnswer: [{ text: 'Lists Rent', notice: true, displayOnly: true }]
      });
      expect(text).toBe('Answer');
    });
  });

  describe('clampAnswerText', () => {
    test('caps at MAX_ANSWER_ITEM_CHARS with ellipsis', () => {
      const out = clampAnswerText('y'.repeat(MAX_ANSWER_ITEM_CHARS + 50));
      expect(out.length).toBe(MAX_ANSWER_ITEM_CHARS + 1);
      expect(out.endsWith('…')).toBe(true);
    });

    test('strips invisible characters from model output', () => {
      const zw = String.fromCharCode(0x200b);
      expect(clampAnswerText(`a${zw}b`)).toBe('ab');
    });
  });

  describe('reconcileInlineCitations', () => {
    test('keeps resolvable tokens, strips unresolvable ones, tidies spacing', () => {
      const out = reconcileInlineCitations(
        'Fact one [doc-1] . Fact two [doc-7].',
        new Set(['doc-1'])
      );
      expect(out).toBe('Fact one [doc-1]. Fact two.');
    });

    test('passes through text without citation tokens', () => {
      expect(reconcileInlineCitations('no citations here', new Set())).toBe('no citations here');
    });
  });

  describe('formatForMemory', () => {
    test('joins answers and appends referenced source names', () => {
      const out = formatForMemory(
        { documentAnswer: [{ text: 'A.' }], modelAnswer: [{ text: 'B.' }], followUps: [] },
        [{ name: 'report.pdf' }, { name: 'notes.txt' }]
      );
      expect(out).toBe('A.\nB.\n[Referenced: report.pdf, notes.txt]');
    });

    test('returns placeholder when nothing was produced', () => {
      expect(formatForMemory({ documentAnswer: [], modelAnswer: [], followUps: [] })).toBe(
        'No answer produced.'
      );
    });
  });
});
