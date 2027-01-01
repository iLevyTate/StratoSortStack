/**
 * decideRouting: route only to a confident match, otherwise needs review.
 */

const {
  decideRouting,
  findNameMatch,
  NAME_ONLY_MAX_CONFIDENCE
} = require('../src/main/services/organization/routingDecision');

const A = { id: 'a', name: 'Alpha', path: '/Users/example/L/Alpha' };
const B = { id: 'b', name: 'Beta', path: '/Users/example/L/Beta' };
const DOCS = { id: 'd', name: 'Documents', path: '/Users/example/L/Documents' };
const UNC = {
  id: 'u',
  name: 'Uncategorized',
  path: '/Users/example/L/Uncategorized',
  isDefault: true
};
const FOLDERS = [A, B, UNC];

/** A canonicalized, source-tagged suggestion as the engine builds them. */
const s = (folder, score, source, extra = {}) => ({
  folder: folder.name,
  path: folder.path,
  folderId: folder.id,
  isSmartFolder: true,
  score,
  confidence: score,
  source,
  ...extra
});

const file = (analysis = {}, name = 'notes.md') => ({
  name,
  extension: name.split('.').pop(),
  path: `/Users/example/Downloads/${name}`,
  analysis
});

test('a template folder in front does not hide a confident content match', () => {
  const strategy = s(B, 0.9, 'strategy', { method: 'strategy_based' });
  const semantic = s(A, 0.7, 'semantic');
  const decision = decideRouting({
    file: file(),
    ranked: [strategy, semantic],
    sourceSuggestions: [strategy, semantic],
    smartFolders: FOLDERS
  });
  expect(decision.needsReview).toBe(false);
  expect(decision.basis).toBe('content_match');
  expect(decision.candidate.folder).toBe('Alpha');
});

test('a feedback rule that lifted the folder counts as learned', () => {
  const semantic = s(A, 0.42, 'semantic', { memoryAdjustment: { boost: 0.1, penalty: 0 } });
  const decision = decideRouting({
    file: file(),
    ranked: [semantic],
    sourceSuggestions: [s(A, 0.42, 'semantic')],
    smartFolders: FOLDERS
  });
  expect(decision.basis).toBe('learned');
});

test('a confident folder ranked second wins over a weaker one in front', () => {
  const llm = s(A, 0.6, 'llm', { method: 'llm_creative' });
  const semantic = s(B, 0.8, 'semantic');
  const decision = decideRouting({
    file: file(),
    ranked: [llm, semantic],
    sourceSuggestions: [llm, semantic],
    smartFolders: FOLDERS
  });
  // The second folder is the confident one, so it is routed there.
  expect(decision.needsReview).toBe(false);
  expect(decision.candidate.folder).toBe('Beta');
});

test('a semantic match to the default folder is not a match', () => {
  const semantic = s(UNC, 0.9, 'semantic');
  const decision = decideRouting({
    file: file(),
    ranked: [semantic],
    sourceSuggestions: [semantic],
    smartFolders: FOLDERS
  });
  expect(decision.needsReview).toBe(true);
  expect(decision.reason).toBe('no_match');
});

test('a folder named after the file type is a name match, capped below auto-move', () => {
  const decision = decideRouting({
    file: file({ confidence: 95 }, 'report.pdf'),
    ranked: [],
    sourceSuggestions: [],
    smartFolders: [A, DOCS, UNC]
  });
  expect(decision.needsReview).toBe(false);
  expect(decision.basis).toBe('name_match');
  expect(decision.candidate.folder).toBe('Documents');
  expect(decision.candidate.confidence).toBe(NAME_ONLY_MAX_CONFIDENCE);
  expect(decision.nameMatch).toEqual({ kind: 'type', value: 'Documents' });
});

describe('explicit extension rules', () => {
  const prints = { ...B, description: 'Any .stl, .3mf or .obj file' };
  const semantic = s(A, 0.69, 'semantic');
  const decide = (folders, name = 'part.stl', ranked = [semantic]) =>
    decideRouting({
      file: file({ category: A.name, confidence: 96 }, name),
      ranked,
      sourceSuggestions: [semantic],
      smartFolders: [...folders, UNC],
      useLabels: false
    });

  test.each([
    [prints, 'part.STL'],
    [{ ...B, keywords: ['pine'] }, 'strategy.pine']
  ])('a specific rule in %j outranks competing content for %s', (folder, name) => {
    const result = decide([A, folder], name);
    expect(result.candidate.folder).toBe(B.name);
    expect(result.basis).toBe('name_match');
    expect(result.candidate.confidence).toBe(NAME_ONLY_MAX_CONFIDENCE);
  });

  test('a learned correction still outranks an explicit extension', () => {
    const correction = { ...semantic, method: 'learned_correction' };
    expect(decide([A, prints], 'part.stl', [correction]).basis).toBe('learned');
  });

  test('guesses, generic buckets and unresolved claims cannot override content', () => {
    expect(decide([A, { ...B, name: '3D Prints' }]).candidate.folder).toBe(A.name);
    expect(decide([A, { ...DOCS, description: 'All .pdf' }], 'x.pdf').candidate.folder).toBe(
      A.name
    );
    const extra = { ...B, id: 'c', name: 'Gamma', path: '/Gamma', description: 'Store .stl' };
    expect(decide([A, prints, extra]).candidate.folder).toBe(A.name);
  });
});

test('labels only name a folder when the routing mode ranks by them', () => {
  const named = file({ category: 'Alpha', vendor: 'Beta' });
  expect(findNameMatch(named, FOLDERS, { useLabels: false })).toBeNull();
  expect(findNameMatch(named, FOLDERS, { useLabels: true })).toMatchObject({
    kind: 'label',
    field: 'category'
  });
  // An embedding override replaced the label with the content's folder.
  const overridden = file({ category: 'Alpha', categorySource: 'embedding_override' });
  expect(findNameMatch(overridden, FOLDERS, { useLabels: true })).toBeNull();
});

describe('the analysis label agrees with the content', () => {
  // Measured on the tour folders: Qwen2.5 7B answers "Uncategorized" for files
  // that fit no folder, Llama 3.2 3B never does (modelRegistry labelsCanAbstain).
  const ABSTAINS = 'Qwen2.5-7B-Instruct-Q4_K_M.gguf';
  const NEVER_ABSTAINS = 'Llama-3.2-3B-Instruct-Q4_K_M.gguf';
  // Long documents against short folder descriptions score well under the
  // confident content score even when the folder is right.
  const weakA = () => [s(A, 0.46, 'semantic'), s(B, 0.41, 'semantic')];
  // The file's own text against the folders (its stored chunk vectors); the
  // summary vector behind `sources` is built from the model's own words.
  const textA = () => [
    { folder: 'Alpha', path: A.path, score: 0.62 },
    { folder: 'Beta', path: B.path, score: 0.45 }
  ];
  const decide = (analysis, sources = weakA(), textMatches = textA()) =>
    decideRouting({
      file: file(analysis),
      ranked: sources,
      sourceSuggestions: sources,
      smartFolders: FOLDERS,
      textMatches,
      useLabels: false
    });

  test('routes to that folder when the label comes from a model that can say no folder fits', () => {
    const decision = decide({ category: 'Alpha', model: ABSTAINS });
    expect(decision.needsReview).toBe(false);
    expect(decision.basis).toBe('label_agreement');
    expect(decision.candidate.folder).toBe('Alpha');
  });

  test('needs review when the model always names a folder', () => {
    const decision = decide({ category: 'Alpha', model: NEVER_ABSTAINS });
    expect(decision.needsReview).toBe(true);
    expect(decision.reason).toBe('weak_match');
  });

  test("needs review when the file's own text is closest to another folder", () => {
    const textB = [
      { folder: 'Beta', path: B.path, score: 0.64 },
      { folder: 'Alpha', path: A.path, score: 0.41 }
    ];
    const decision = decide({ category: 'Alpha', model: ABSTAINS }, weakA(), textB);
    expect(decision.needsReview).toBe(true);
    expect(decision.textBest).toEqual({ folder: 'Beta', score: 0.64 });
  });

  test("needs review when the file's own text is a weak or close match", () => {
    const agree = { category: 'Alpha', model: ABSTAINS };
    // Measured: Search Console exports sat at 50-53% for "Marketing".
    const weak = [
      { folder: 'Alpha', path: A.path, score: 0.53 },
      { folder: 'Beta', path: B.path, score: 0.4 }
    ];
    const close = [
      { folder: 'Alpha', path: A.path, score: 0.6 },
      { folder: 'Beta', path: B.path, score: 0.59 }
    ];
    expect(decide(agree, weakA(), weak).needsReview).toBe(true);
    expect(decide(agree, weakA(), close).needsReview).toBe(true);
  });

  test('needs review when the file has no text of its own to check', () => {
    expect(decide({ category: 'Alpha', model: ABSTAINS }, weakA(), []).needsReview).toBe(true);
  });

  test('needs review when the label names another folder', () => {
    expect(decide({ category: 'Beta', model: ABSTAINS }).needsReview).toBe(true);
  });

  test('needs review when the model said no folder fits', () => {
    expect(decide({ category: 'Uncategorized', model: ABSTAINS }).needsReview).toBe(true);
  });

  const summaryA = () => [s(A, 0.61, 'semantic'), s(B, 0.49, 'semantic')];
  const rejects = { category: 'Uncategorized', model: ABSTAINS };
  const catchAllFirst = [
    { folder: UNC.name, score: 0.6 },
    { folder: A.name, score: 0.55 }
  ];

  test('a moderate summary match does not overrule a trusted no-folder answer', () => {
    expect(decide(rejects, summaryA(), [])).toMatchObject({
      needsReview: true,
      reason: 'unconfirmed',
      best: { folder: 'Alpha', score: 0.61 }
    });
    const override = { ...rejects, category: 'Alpha', categorySource: 'embedding_override' };
    expect(
      decide({ ...override, llmOriginalCategory: 'Uncategorized' }, summaryA()).needsReview
    ).toBe(true);
    expect(decide(override, summaryA()).basis).toBe('content_match');
  });

  test('a missing, guessed or unreliable label does not veto a match', () => {
    for (const analysis of [
      {},
      { ...rejects, _isFallback: true },
      { ...rejects, model: NEVER_ABSTAINS }
    ]) {
      expect(decide(analysis, summaryA(), []).basis).toBe('content_match');
    }
  });

  test('the catch-all can contradict a summary even for a model that always picks a folder', () => {
    const label = { category: 'Alpha', model: NEVER_ABSTAINS };
    expect(decide(label, summaryA(), catchAllFirst).reason).toBe('unconfirmed');
    expect(
      decide(label, summaryA(), [
        { folder: A.name, score: 0.63 },
        { folder: UNC.name, score: 0.6 }
      ]).needsReview
    ).toBe(true);
    expect(
      decide(label, summaryA(), [
        { folder: A.name, score: 0.63 },
        { folder: B.name, score: 0.61 },
        { folder: UNC.name, score: 0.4 }
      ]).basis
    ).toBe('content_match');
  });

  test('a clear match survives a different label or a missing text index', () => {
    expect(decide({ category: 'Beta', model: ABSTAINS }, summaryA(), []).basis).toBe(
      'content_match'
    );
    expect(decide(rejects, [s(A, 0.8, 'semantic')], []).basis).toBe('content_match');
  });

  test('a conflicting summary cannot slip through the second-ranked content path', () => {
    const sources = [s(B, 0.8, 'strategy'), ...summaryA()];
    expect(decide(rejects, sources, catchAllFirst).needsReview).toBe(true);
  });

  test('a cluster or direct recommendation can still independently clear the bar', () => {
    for (const source of ['cluster', 'llm']) {
      const confirmed = [...summaryA(), s(A, 0.58, source)];
      expect(decide(rejects, confirmed, catchAllFirst).basis).toBe('content_match');
      const weak = [...summaryA(), s(A, 0.46, source)];
      expect(decide(rejects, weak, catchAllFirst).needsReview).toBe(true);
    }
  });

  test('a renamed catch-all is recognized by its flag', () => {
    const text = [
      { folder: 'Other files', score: 0.62, isDefault: true },
      { folder: A.name, score: 0.58 }
    ];
    expect(decide({}, summaryA(), text).reason).toBe('unconfirmed');
  });

  test('learned choices and explicit file type rules still apply', () => {
    const learned = [s(A, 0.61, 'semantic', { method: 'learned_correction' })];
    expect(decide(rejects, learned, catchAllFirst).basis).toBe('learned');
    const decision = decideRouting({
      file: file(rejects, 'memo.pdf'),
      ranked: summaryA(),
      sourceSuggestions: summaryA(),
      smartFolders: [...FOLDERS, DOCS],
      textMatches: catchAllFirst
    });
    expect(decision.basis).toBe('name_match');
    expect(decision.candidate.folder).toBe('Documents');
  });

  describe('breaks a tie between two folders the content fits', () => {
    const tie = (a = 0.6, b = 0.59) => [s(A, a, 'semantic'), s(B, b, 'semantic')];
    const image = (analysis, sources = tie()) =>
      decideRouting({
        file: file(analysis, 'photo.jpg'),
        ranked: sources,
        sourceSuggestions: sources,
        smartFolders: FOLDERS,
        useLabels: false
      });

    test('when a trusted label or a vision label names the one in front', () => {
      expect(decide({ category: 'Alpha', model: ABSTAINS }, tie(), []).basis).toBe(
        'label_agreement'
      );
      expect(image({ category: 'Alpha' }).basis).toBe('label_agreement');
      expect(image({ category: 'Alpha', model: 'cloud', provider: 'cloud' }).basis).toBe(
        'label_agreement'
      );
    });

    test('not when the label names the other folder, is a guess, or is untrusted', () => {
      for (const analysis of [
        { category: 'Beta' },
        { category: 'Uncategorized' },
        { category: 'Alpha', _isFallback: true },
        { category: 'Alpha', model: NEVER_ABSTAINS }
      ]) {
        expect(image(analysis).needsReview).toBe(true);
      }
      expect(decide({ category: 'Alpha' }, tie(), []).needsReview).toBe(true);
    });

    test('not when the content is under the bar or the catch-all contradicts it', () => {
      expect(image({ category: 'Alpha' }, tie(0.54, 0.53)).needsReview).toBe(true);
      expect(decide({ category: 'Alpha', model: ABSTAINS }, tie(), catchAllFirst).needsReview).toBe(
        true
      );
    });
  });

  describe('the folder the text model chose comes first', () => {
    const clearA = () => [s(A, 0.62, 'semantic'), s(B, 0.5, 'semantic')];
    const pick = (analysis, sources = clearA(), extra = {}) =>
      decideRouting({
        file: file(analysis, extra.name || 'notes.pdf'),
        ranked: sources,
        sourceSuggestions: sources,
        smartFolders: extra.folders || FOLDERS,
        textMatches: extra.text || [],
        useLabels: false,
        labelFirst: extra.labelFirst ?? true
      });
    const saysB = { category: 'Beta', model: ABSTAINS };

    test('over a folder whose description scores higher', () => {
      const decision = pick(saysB);
      expect(decision.basis).toBe('ai_label');
      expect(decision.candidate.folder).toBe('Beta');
      expect(decision.best).toEqual({ folder: 'Alpha', score: 0.62 });
    });

    test('for a file no description matches well', () => {
      expect(pick(saysB, weakA())).toMatchObject({ needsReview: false, basis: 'ai_label' });
      const unranked = pick(saysB, []);
      expect(unranked.candidate).toMatchObject({ folder: 'Beta', isSmartFolder: true });
      expect(unranked.candidate.confidence).toBeLessThanOrEqual(NAME_ONLY_MAX_CONFIDENCE);
    });

    // Claude is told it may answer that no folder fits, and does.
    const claude = { category: 'Beta', model: 'claude-opus-5-5', provider: 'anthropic' };

    test.each(['notes.pdf', 'photo.jpg'])('when Claude read %s', (name) => {
      const decision = pick(claude, clearA(), { name });
      expect(decision.basis).toBe('ai_label');
      expect(decision.candidate.folder).toBe('Beta');
    });

    test('not when Claude says no folder fits an image', () => {
      const none = { ...claude, category: 'Uncategorized' };
      expect(pick(none, weakA(), { name: 'photo.jpg' }).needsReview).toBe(true);
    });

    test('not for an image read by a local model, or a model behind another cloud address', () => {
      for (const model of ['llava-v1.6-mistral-7b-Q4_K_M.gguf', ABSTAINS]) {
        const local = { category: 'Beta', model, provider: 'local' };
        expect(pick(local, clearA(), { name: 'photo.jpg' }).basis).toBe('content_match');
      }
      expect(pick({ ...claude, provider: 'openaiCompatible' }).basis).toBe('content_match');
      expect(pick({ ...claude, provider: undefined }).basis).toBe('content_match');
    });

    test('and keeps the content explanation when the content says the same', () => {
      expect(pick({ category: 'Alpha', model: ABSTAINS }).basis).toBe('content_match');
    });

    test('not when a description matched clearly better in the analysis', () => {
      const overridden = {
        category: 'Alpha',
        llmOriginalCategory: 'Beta',
        categorySource: 'embedding_override',
        model: ABSTAINS
      };
      const decision = pick(overridden);
      expect(decision.basis).toBe('content_match');
      expect(decision.candidate.folder).toBe('Alpha');
    });

    test('not for a guess, a model that always names a folder, an image, or Embedding-first', () => {
      for (const [analysis, extra] of [
        [{ ...saysB, _isFallback: true }],
        [{ ...saysB, model: NEVER_ABSTAINS }],
        [{ category: 'Beta' }],
        [saysB, { name: 'photo.jpg' }],
        [saysB, { labelFirst: false }]
      ]) {
        const decision = pick(analysis, clearA(), extra);
        expect(decision.basis).toBe('content_match');
        expect(decision.candidate.folder).toBe('Alpha');
      }
    });

    test('a label that says nothing fits, or names no folder, does not pick one', () => {
      expect(pick({ category: 'Uncategorized', model: ABSTAINS }).needsReview).toBe(true);
      expect(pick({ category: 'Recipes', model: ABSTAINS }).basis).toBe('content_match');
    });

    test("after the user's corrections and a folder that claims the extension", () => {
      const corrected = [
        s(A, 0.6, 'semantic', { method: 'learned_correction' }),
        s(B, 0.5, 'semantic')
      ];
      expect(pick(saysB, corrected).basis).toBe('learned');
      const prints = { ...A, description: 'Ready to slice .stl and .3mf models' };
      const claimed = pick(saysB, weakA(), { name: 'part.stl', folders: [prints, B, UNC] });
      expect(claimed.basis).toBe('name_match');
      expect(claimed.candidate.folder).toBe('Alpha');
    });
  });

  test('needs review when the label is a filename guess', () => {
    const decision = decide({ category: 'Alpha', model: ABSTAINS, _isFallback: true });
    expect(decision.needsReview).toBe(true);
  });

  test("reads the model's own label when an embedding override replaced it", () => {
    const overridden = { category: 'Alpha', categorySource: 'embedding_override', model: ABSTAINS };
    expect(decide({ ...overridden, llmOriginalCategory: 'Beta' }).needsReview).toBe(true);
    expect(decide({ ...overridden, llmOriginalCategory: 'Alpha' }).basis).toBe('label_agreement');
  });
});
