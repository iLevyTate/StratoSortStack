/**
 * Tests for Suggestion Ranker
 * Tests ranking, deduplication, and scoring for organization suggestions
 */

describe('Suggestion Ranker', () => {
  let rankSuggestions;
  let applySourceWeight;
  let calculateConfidence;
  let generateExplanation;
  let combineSuggestions;
  let sourceWeights;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.resetModules();

    const module = require('../src/main/services/organization/suggestionRanker');
    rankSuggestions = module.rankSuggestions;
    applySourceWeight = module.applySourceWeight;
    calculateConfidence = module.calculateConfidence;
    generateExplanation = module.generateExplanation;
    combineSuggestions = module.combineSuggestions;
    sourceWeights = module.sourceWeights;
  });

  describe('sourceWeights', () => {
    test('defines expected weights', () => {
      // LLM content analysis is PRIMARY - highest weight
      expect(sourceWeights.llm).toBe(1.5);
      expect(sourceWeights.user_pattern).toBe(1.2);
      expect(sourceWeights.semantic).toBe(1.1);
      expect(sourceWeights.cluster).toBe(1.1);
      expect(sourceWeights.pattern).toBe(1.0);
      expect(sourceWeights.strategy).toBe(1.0);
      expect(sourceWeights.llm_creative).toBe(0.7);
    });
  });

  describe('rankSuggestions', () => {
    // An improvement candidate carries a +0.2 fit bonus. Merged into a real
    // match for the same folder it took that match's source, and the primary
    // filter then threw the folder out.
    test('an improvement candidate never replaces a real match for the same folder', () => {
      const result = rankSuggestions([
        { folder: 'GSC', score: 0.55, confidence: 0.55, source: 'semantic' },
        { folder: 'gsc', score: 0.65, confidence: 0.45, source: 'improvement' }
      ]);

      expect(result).toHaveLength(1);
      expect(result[0].source).toBe('semantic');
      expect(result[0].score).toBe(0.55);
      expect(result[0].confidence).toBe(0.55);
    });

    test('a real match arriving after an improvement candidate replaces it', () => {
      const result = rankSuggestions([
        { folder: 'GSC', score: 0.65, confidence: 0.45, source: 'improvement' },
        { folder: 'gsc', score: 0.5, confidence: 0.5, source: 'cluster' }
      ]);

      expect(result).toHaveLength(1);
      expect(result[0].source).toBe('cluster');
      expect(result[0].score).toBe(0.5);
    });

    test('deduplicates by folder name', () => {
      const suggestions = [
        { folder: 'Documents', score: 0.8, confidence: 0.7 },
        { folder: 'documents', score: 0.6, confidence: 0.5 }, // Duplicate (case-insensitive)
        { folder: 'Photos', score: 0.9, confidence: 0.8 }
      ];

      const result = rankSuggestions(suggestions);

      expect(result).toHaveLength(2);
      expect(result.map((s) => s.folder.toLowerCase())).toContain('documents');
      expect(result.map((s) => s.folder.toLowerCase())).toContain('photos');
    });

    test('merges scores for duplicates (takes max)', () => {
      const suggestions = [
        { folder: 'Documents', score: 0.6, confidence: 0.5 },
        { folder: 'documents', score: 0.8, confidence: 0.7 }
      ];

      const result = rankSuggestions(suggestions);

      expect(result).toHaveLength(1);
      expect(result[0].score).toBe(0.8);
      expect(result[0].confidence).toBe(0.7);
    });

    test('a duplicate that takes over the source brings what its explanation is written from', () => {
      const result = rankSuggestions([
        { folder: 'SEO', score: 0.4, confidence: 0.4, source: 'semantic', method: 'semantic' },
        {
          folder: 'seo',
          score: 0.6,
          confidence: 0.6,
          source: 'strategy',
          method: 'strategy_based',
          strategyName: 'Date-Based',
          namedBy: 'category'
        }
      ]);

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        folder: 'SEO',
        source: 'strategy',
        strategyName: 'Date-Based',
        namedBy: 'category'
      });
    });

    test('a weaker duplicate leaves the source and its explanation fields alone', () => {
      const result = rankSuggestions([
        {
          folder: 'SEO',
          score: 0.6,
          confidence: 0.6,
          source: 'strategy',
          strategyName: 'Date-Based',
          namedBy: 'category'
        },
        { folder: 'seo', score: 0.4, confidence: 0.4, source: 'semantic' }
      ]);

      expect(result[0]).toMatchObject({
        source: 'strategy',
        strategyName: 'Date-Based',
        namedBy: 'category'
      });
    });

    test('a lower-scored learned folder keeps its source when a content match agrees', () => {
      // Four corrections taught GSC; the content match also leans to GSC,
      // slightly below Bing. That agreement must not hand the folder to Bing.
      const input = [
        { folder: 'Bing', score: 0.62, confidence: 0.62, source: 'semantic' },
        { folder: 'GSC', score: 0.61, confidence: 0.61, source: 'semantic' },
        { folder: 'GSC', score: 0.6, confidence: 0.6, source: 'user_pattern' }
      ];
      for (const order of [input, [...input].reverse()]) {
        const result = rankSuggestions(order);
        expect(result[0]).toMatchObject({ folder: 'GSC', source: 'user_pattern' });
        expect(result[0].score).toBe(0.61);
      }
    });

    test('sorts by weighted score', () => {
      const suggestions = [
        { folder: 'Low', score: 0.5, confidence: 0.5, source: 'strategy' },
        { folder: 'High', score: 0.5, confidence: 0.5, source: 'user_pattern' }
      ];

      const result = rankSuggestions(suggestions);

      // user_pattern has weight 1.5, strategy has 1.0
      expect(result[0].folder).toBe('High');
    });

    test('skips suggestions without folder', () => {
      const suggestions = [
        { folder: 'Documents', score: 0.8 },
        { folder: null, score: 0.9 },
        { folder: '', score: 0.7 }
      ];

      const result = rankSuggestions(suggestions);

      expect(result).toHaveLength(1);
      expect(result[0].folder).toBe('Documents');
    });

    test('adds weightedScore property', () => {
      const suggestions = [{ folder: 'Test', score: 0.8, source: 'semantic' }];

      const result = rankSuggestions(suggestions);

      expect(result[0].weightedScore).toBeDefined();
      expect(result[0].weightedScore).toBe(0.8 * 1.1); // semantic weight
    });
  });

  describe('applySourceWeight', () => {
    test('applies semantic weight', () => {
      const score = applySourceWeight({ score: 1.0, source: 'semantic' });
      expect(score).toBe(1.1);
    });

    test('applies user_pattern weight', () => {
      const score = applySourceWeight({ score: 1.0, source: 'user_pattern' });
      expect(score).toBe(1.2);
    });

    test('applies llm weight', () => {
      const score = applySourceWeight({ score: 1.0, source: 'llm' });
      expect(score).toBe(1.5); // LLM is PRIMARY - highest weight
    });

    test('returns default weight for unknown source', () => {
      const score = applySourceWeight({ score: 1.0, source: 'unknown' });
      expect(score).toBe(1.0);
    });

    test('handles missing score', () => {
      const score = applySourceWeight({ source: 'semantic' });
      expect(score).toBe(0);
    });
  });

  describe('calculateConfidence', () => {
    test('returns 0 for null suggestion', () => {
      expect(calculateConfidence(null)).toBe(0);
    });

    test('returns existing confidence', () => {
      const confidence = calculateConfidence({ confidence: 0.75 });
      expect(confidence).toBe(0.75);
    });

    test('falls back to score if no confidence', () => {
      const confidence = calculateConfidence({ score: 0.6 });
      expect(confidence).toBe(0.6);
    });

    // F-201 (CP-25): the "trust the LLM's explicit category" boost lives in
    // `score` (≥ 0.95) while `confidence` carries the calibrated cap (≤ 0.75).
    // Reading confidence first made the boost dead on the auto-organize path.
    test('takes the higher of confidence and score so a quality boost reaches the threshold', () => {
      expect(calculateConfidence({ confidence: 0.6, score: 0.95 })).toBe(0.95);
      expect(calculateConfidence({ confidence: 0.8, score: 0.5 })).toBe(0.8);
      expect(calculateConfidence({ confidence: 0, score: 0.4 })).toBe(0.4);
    });

    // The cluster boost multiplies `score` by 1.3 for ranking, so a strong
    // match arrives here above 1. Organize reads anything above 1 as a
    // percentage, which turned 1.24 into "1% confidence" on the card.
    test('never reports more than 1 for a score a ranking boost pushed past it', () => {
      expect(calculateConfidence({ confidence: 0.75, score: 0.95 * 1.3 })).toBe(1);
      expect(calculateConfidence({ score: 1.01 })).toBe(1);
    });

    test('does not boost confidence for multiple sources alone', () => {
      const confidence = calculateConfidence({
        confidence: 0.7,
        sources: ['semantic', 'pattern']
      });
      expect(confidence).toBe(0.7);
    });

    test('boosts confidence for user_pattern source', () => {
      const confidence = calculateConfidence({
        confidence: 0.7,
        source: 'user_pattern'
      });
      expect(confidence).toBe(0.91); // 0.7 * 1.3
    });

    test('caps confidence at 1.0', () => {
      const confidence = calculateConfidence({
        confidence: 0.9,
        source: 'user_pattern'
      });
      expect(confidence).toBeLessThanOrEqual(1.0);
    });

    test('rounds to 2 decimal places', () => {
      const confidence = calculateConfidence({ confidence: 0.333 });
      expect(confidence).toBe(0.33);
    });
  });

  describe('generateExplanation', () => {
    test('returns default message for null suggestion', () => {
      const explanation = generateExplanation(null, {});
      expect(explanation).toContain('No clear match');
    });

    test('the catch-all fallback says nothing matched', () => {
      expect(generateExplanation({ source: 'default', folder: 'Uncategorized' }, {})).toBe(
        'No Smart Folder matched what this file contains'
      );
    });

    test('generates semantic explanation', () => {
      const explanation = generateExplanation(
        { source: 'semantic', folder: 'Documents' },
        { extension: '.pdf' }
      );
      expect(explanation).toContain('meaning matches');
      expect(explanation).toContain('Documents');
    });

    test('generates user_pattern explanation', () => {
      const explanation = generateExplanation({ source: 'user_pattern' }, { extension: '.pdf' });
      expect(explanation).toContain('organized similar files');
    });

    test('generates strategy explanation', () => {
      const explanation = generateExplanation(
        { source: 'strategy', strategyName: 'Project-Based' },
        { extension: '.pdf' }
      );
      expect(explanation).toContain('Project-Based');
    });

    test('explains a strategy suggestion by what named its folder, not by the template title', () => {
      const file = { extension: '.md' };
      const strategy = { source: 'strategy', strategyName: 'Date-Based', folder: 'SEO' };

      const byCategory = generateExplanation({ ...strategy, namedBy: 'category' }, file);
      expect(byCategory).toBe('The analysis labeled this file "SEO"');
      expect(byCategory).not.toContain('Date-Based');

      expect(
        generateExplanation({ ...strategy, folder: 'Documents', namedBy: 'fileType' }, file)
      ).toBe('"Documents" matches this file\'s type');
      expect(
        generateExplanation({ ...strategy, folder: 'Keyword research', namedBy: 'purpose' }, file)
      ).toBe('The analysis described this file as "Keyword research"');
    });

    test('generates llm explanation', () => {
      const explanation = generateExplanation({ source: 'llm' }, { extension: '.pdf' });
      expect(explanation).toContain('content and purpose');
    });

    test('generates pattern explanation', () => {
      const explanation = generateExplanation({ source: 'pattern' }, { extension: 'pdf' });
      expect(explanation).toContain('PDF');
    });

    test('generates llm_creative explanation with reasoning', () => {
      const explanation = generateExplanation(
        { source: 'llm_creative', reasoning: 'Custom reasoning here' },
        { extension: '.pdf' }
      );
      expect(explanation).toBe('Custom reasoning here');
    });

    test('falls back to generic explanation for unknown source', () => {
      const explanation = generateExplanation({ source: 'unknown_source' }, { extension: '.pdf' });
      expect(explanation).toContain('file analysis');
    });
  });

  describe('combineSuggestions', () => {
    test('combines suggestions from multiple sources', () => {
      const sources = {
        semantic: [{ folder: 'Docs', score: 0.8 }],
        pattern: [{ folder: 'Files', score: 0.7 }]
      };

      const result = combineSuggestions(sources);

      expect(result).toHaveLength(2);
      expect(result[0].source).toBe('semantic');
      expect(result[1].source).toBe('pattern');
    });

    test('handles empty sources', () => {
      const sources = {
        semantic: [],
        pattern: []
      };

      const result = combineSuggestions(sources);

      expect(result).toHaveLength(0);
    });

    test('adds source tag to each suggestion', () => {
      const sources = {
        llm: [
          { folder: 'AI', score: 0.9 },
          { folder: 'ML', score: 0.8 }
        ]
      };

      const result = combineSuggestions(sources);

      expect(result.every((s) => s.source === 'llm')).toBe(true);
    });
  });
});

describe('capSuggestionConfidence', () => {
  const {
    capSuggestionConfidence,
    calculateConfidence
  } = require('../src/main/services/organization/suggestionRanker');

  test('a user pattern is capped after its confidence boost', () => {
    const capped = capSuggestionConfidence(
      { folder: 'Invoices', source: 'user_pattern', score: 0.9, confidence: 0.9 },
      0.7
    );
    expect(calculateConfidence(capped)).toBeLessThanOrEqual(0.7);
    expect(capped.folder).toBe('Invoices');
  });

  test('other sources are capped at the value itself, lower values are kept', () => {
    expect(capSuggestionConfidence({ source: 'llm', score: 0.95, confidence: 0.6 }, 0.7)).toEqual({
      source: 'llm',
      score: 0.7,
      confidence: 0.6
    });
  });
});

describe('generateExplanation for a label that agrees with the content', () => {
  const {
    generateExplanation: explain
  } = require('../src/main/services/organization/suggestionRanker');

  test('names both signals that point to the folder', () => {
    expect(
      explain({ folder: 'Finance', source: 'semantic', labelAgreement: true }, { name: 'q2.txt' })
    ).toBe('The analysis and the file\'s meaning both point to "Finance"');
  });
});
