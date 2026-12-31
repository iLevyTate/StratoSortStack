// @ts-check
/**
 * Needs-review routing: is the engine's best folder a confident match?
 *
 * Every candidate the engine ranks clears some floor (semantic matches only
 * need 0.4), so a file that fits no folder still landed in whichever folder
 * came out on top. A file is routed to a Smart Folder only when one of these
 * holds for that folder:
 *
 *   - learned: a learned correction or a saved feedback rule points there. A
 *     learned pattern ("a PDF labeled X went to Y before") is not enough: it
 *     knows the file type and the label, not the file, and most patterns come
 *     from the app's own moves, so one wrong move would repeat itself. It can
 *     rank a folder, never route to it
 *   - label: the text model that read the file named it, and that model is one
 *     that answers "Uncategorized" when nothing fits (modelRegistry
 *     labelsCanAbstain). The analysis step already hands the file to the
 *     folder whose description matches clearly better (categorySource
 *     embedding_override), so a label that got this far was not outweighed.
 *     Not for images a local model read, whose labels say what a picture looks
 *     like, and not when
 *     the user chose Embedding-first routing
 *   - content: what the file contains matches it at CONFIDENT_CONTENT_SCORE
 *     or more, and no other folder comes within AMBIGUOUS_MARGIN. A summary
 *     alone must also clear the no-folder checks below.
 *   - agreement: the analysis model labeled the file with this folder, the
 *     content's best match is this folder, the model is one that answers
 *     "Uncategorized" when nothing fits (modelRegistry labelsCanAbstain), and
 *     the file's own text (its stored chunk vectors) matches this folder at
 *     CONFIDENT_CONTENT_SCORE or more with the same margin. The content score
 *     comes from a vector that embeds the model's summary and keywords, so on
 *     its own it repeats the label; the text is the independent check
 *   - tie: two folders match the content about equally, and the analysis
 *     model's label names the one in front
 *   - name: the folder claims the file's extension, is named outright by the
 *     file's type, or (in the routing modes that rank by the analysis label)
 *     is named outright by that label or by the file's vendor, organization,
 *     sender, entity or project
 *
 * Otherwise the file needs review: it goes to the default folder when one
 * exists, and stays unassigned when none does. Template strategies (date,
 * project, workflow) never decide: they describe naming and subfolders, not
 * which folder a file belongs in.
 *
 * @module services/organization/routingDecision
 */

const path = require('path');
const { THRESHOLDS } = require('../../../shared/performanceConstants');
const {
  findSmartFolderNamedByLabel,
  findExtensionMatch,
  isDefaultCategoryName
} = require('../../../shared/categoryFolderMatching');
const { isFallbackAnalysis } = require('../../../shared/analysisProvenance');
const { normalizePathForIndex } = require('../../../shared/pathSanitization');
const { labelsCanAbstain } = require('../../../shared/modelRegistry');
const { getFileTypeCategory } = require('../autoOrganize/fileTypeUtils');

/**
 * Content score a folder needs before it counts as a confident match. The
 * analysis step already treats this as a confident folder match
 * (THRESHOLDS.FOLDER_MATCH_CONFIDENCE), and Hybrid routing asks the text model
 * for help below it (hybridLLMThreshold). The engine's own floor for listing
 * a semantic candidate at all is 0.4, which is where an unrelated file could
 * still pick up a folder.
 */
const CONFIDENT_CONTENT_SCORE = THRESHOLDS.FOLDER_MATCH_CONFIDENCE ?? 0.55;

/**
 * Two folders whose content scores are closer than this cannot be told
 * apart. Same value the analysis step uses for "no spread" between its top
 * two folders (CONFIDENCE_CALIBRATION.NO_SPREAD_THRESHOLD), where it caps the
 * file's confidence for the same reason.
 */
const AMBIGUOUS_MARGIN = THRESHOLDS.CONFIDENCE_CALIBRATION?.NO_SPREAD_THRESHOLD ?? 0.03;

// Match the analysis step's requirements for overriding an unmatched label.
const OVERRIDE_FLOOR = THRESHOLDS.FOLDER_MATCH_UNMATCHED_CATEGORY_FLOOR ?? 0.75;
const DEFAULT_MARGIN = THRESHOLDS.CONFIDENCE_CALIBRATION?.NARROW_SPREAD_THRESHOLD ?? 0.07;

/**
 * A folder chosen by name alone, with no ranked evidence of its own, is
 * capped below the auto-organize default (0.75): it routes the file in
 * Organize, but it never moves a file unattended.
 */
const NAME_ONLY_MAX_CONFIDENCE = 0.7;

const ROUTING_BASIS = Object.freeze({
  LEARNED: 'learned',
  LABEL: 'ai_label',
  CONTENT: 'content_match',
  AGREEMENT: 'label_agreement',
  NAME: 'name_match',
  NEEDS_REVIEW: 'needs_review'
});

const REVIEW_REASONS = Object.freeze({
  NO_MATCH: 'no_match',
  WEAK_MATCH: 'weak_match',
  AMBIGUOUS: 'ambiguous',
  UNCONFIRMED: 'unconfirmed'
});

/** Analysis fields whose value can name a folder outright. */
const NAME_FIELDS = ['category', 'vendor', 'organization', 'entity', 'sender', 'project'];

/**
 * @param {any} suggestion
 * @returns {string} same smart folder → same key
 */
function folderKey(suggestion) {
  if (suggestion?.folderId) return `id:${suggestion.folderId}`;
  if (typeof suggestion?.path === 'string' && suggestion.path) {
    return `path:${normalizePathForIndex(suggestion.path)}`;
  }
  return `name:${String(suggestion?.folder || suggestion?.name || '').toLowerCase()}`;
}

/**
 * @param {any} a - suggestion
 * @param {any} b - suggestion or smart folder record
 */
function isSameFolder(a, b) {
  if (!a || !b) return false;
  const bId = b.folderId || b.id;
  if (a.folderId && bId) return a.folderId === bId;
  const bPath = typeof b.path === 'string' ? b.path : '';
  if (typeof a.path === 'string' && a.path && bPath) {
    return normalizePathForIndex(a.path) === normalizePathForIndex(bPath);
  }
  return (
    String(a.folder || a.name || '').toLowerCase() ===
    String(b.folder || b.name || '').toLowerCase()
  );
}

/**
 * @param {any} suggestion
 * @returns {boolean} the default catch-all (it is never a match on its own)
 */
function isDefaultFolderSuggestion(suggestion) {
  return (
    suggestion?.source === 'default' ||
    suggestion?.isDefault === true ||
    isDefaultCategoryName(suggestion?.folder)
  );
}

/**
 * @param {any} suggestion
 * @returns {boolean} a smart folder the engine could send the file to
 */
function isDestinationCandidate(suggestion) {
  return Boolean(
    suggestion &&
    suggestion.isSmartFolder &&
    !suggestion.unresolvedSmartFolder &&
    suggestion.source !== 'improvement' &&
    suggestion.folder &&
    !isDefaultFolderSuggestion(suggestion)
  );
}

/**
 * Best content score per folder, from the per-source suggestions before they
 * are merged. Content evidence is the semantic match, the text model's own
 * folder picks, and cluster membership. The analysis label (method
 * llm_category) is not: its score is lifted to 0.95 whenever it names a
 * folder, so it is judged by the name rule instead.
 *
 * @param {any[]} sourceSuggestions - canonicalized, source-tagged suggestions
 * @returns {{scores: Map<string, number>, nonSemantic: Map<string, number>}}
 */
function buildContentScores(sourceSuggestions) {
  /** @type {Map<string, number>} */
  const scores = new Map();
  /** @type {Map<string, number>} */
  const nonSemantic = new Map();
  for (const suggestion of Array.isArray(sourceSuggestions) ? sourceSuggestions : []) {
    if (!isDestinationCandidate(suggestion)) continue;
    const isContent =
      suggestion.source === 'semantic' ||
      suggestion.source === 'cluster' ||
      (suggestion.source === 'llm' && suggestion.method !== 'llm_category');
    if (!isContent) continue;
    const raw = Number(suggestion.score);
    if (!Number.isFinite(raw)) continue;
    const score = Math.max(0, Math.min(1, raw));
    const key = folderKey(suggestion);
    scores.set(key, Math.max(scores.get(key) || 0, score));
    if (suggestion.source !== 'semantic') {
      nonSemantic.set(key, Math.max(nonSemantic.get(key) || 0, score));
    }
  }
  return { scores, nonSemantic };
}

/**
 * @param {Map<string, number>} contentScores
 * @param {any} suggestion
 */
function contentScoreOf(contentScores, suggestion) {
  return contentScores.get(folderKey(suggestion)) || 0;
}

/**
 * @param {Map<string, number>} contentScores
 * @param {any} suggestion
 * @returns {number} the best content score of any other folder
 */
function bestOtherContentScore(contentScores, suggestion) {
  const own = folderKey(suggestion);
  let best = 0;
  for (const [key, score] of contentScores) {
    if (key !== own && score > best) best = score;
  }
  return best;
}

/**
 * The folder the file names outright, if any: its extension, then its
 * analysis label and entity fields, then its file type.
 *
 * The label and entity fields count only when `useLabels` is set, which the
 * engine does in the routing modes that rank by the label (LLM-only, and
 * Hybrid when embeddings are weak). Embedding routing leaves the label out on
 * purpose: the analysis model is shown the folder list and told to answer
 * with one of its names, so its label names a folder almost every time,
 * including for files that fit none.
 *
 * @param {any} file
 * @param {any[]} smartFolders
 * @param {{ useLabels?: boolean }} [options]
 * @returns {{ folder: any, kind: 'extension'|'label'|'type', field?: string, value?: string, explicit?: boolean } | null}
 */
function findNameMatch(file, smartFolders, { useLabels = true } = {}) {
  const folders = (Array.isArray(smartFolders) ? smartFolders : []).filter(
    (f) => f?.name && !f.isDefault && !isDefaultCategoryName(f.name)
  );
  if (folders.length === 0) return null;

  const extension = String(file?.extension || path.extname(file?.name || file?.path || ''))
    .replace(/^\./, '')
    .toLowerCase();

  const claimed = extension ? findExtensionMatch(extension, folders) : null;
  if (claimed) return { ...claimed, kind: 'extension', value: extension };

  const analysis = file?.analysis && typeof file.analysis === 'object' ? file.analysis : {};
  // A fallback analysis guessed its label from the file name, and an
  // embedding override replaced the model's label with the folder the
  // content matched (judged by the content rule). Neither is a name.
  const labelsUsable =
    useLabels && !isFallbackAnalysis(analysis) && analysis.categorySource !== 'embedding_override';
  if (labelsUsable) {
    for (const field of NAME_FIELDS) {
      const value = analysis[field];
      if (typeof value !== 'string' || !value.trim()) continue;
      const named = findSmartFolderNamedByLabel(value, folders);
      if (named) return { folder: named, kind: 'label', field, value: value.trim() };
    }
  }

  if (extension) {
    const typeName = getFileTypeCategory(extension);
    if (typeName && typeName !== 'Files') {
      const typed = findSmartFolderNamedByLabel(typeName, folders);
      if (typed) return { folder: typed, kind: 'type', value: typeName };
    }
  }
  return null;
}

/** @param {any} file */
function isImageFile(file) {
  const extension = String(file?.extension || path.extname(file?.name || file?.path || ''));
  return getFileTypeCategory(extension.replace(/^\./, '').toLowerCase()) === 'Images';
}

/** @param {any} file */
function isClaudeAnalysis(file) {
  return file?.analysis?.provider === 'anthropic';
}

/**
 * True when the model that read the file can answer that no folder fits: a
 * local text model marked labelsCanAbstain, or Claude. Not every
 * cloud provider, because a custom address can serve a model that always names
 * a folder.
 *
 * @param {any} file
 * @returns {boolean}
 */
function modelCanAbstain(file) {
  const analysis = file?.analysis;
  return isClaudeAnalysis(file) || labelsCanAbstain(analysis?.model);
}

/**
 * The analysis model's own label, when that label is evidence:
 * the model can answer "Uncategorized" (so naming a folder means something) and
 * the analysis is not a filename guess. An embedding override replaced the
 * label with the content's folder, so read the model's original one.
 *
 * @param {any} file
 * @returns {string|null}
 */
function trustedLabel(file) {
  const analysis = file?.analysis && typeof file.analysis === 'object' ? file.analysis : {};
  if (!modelCanAbstain(file) || isFallbackAnalysis(analysis)) return null;
  const label =
    analysis.categorySource === 'embedding_override'
      ? analysis.llmOriginalCategory
      : analysis.category;
  return typeof label === 'string' && label.trim() ? label.trim() : null;
}

/**
 * The folder the AI chose for the file, when that choice decides. For an image
 * only Claude's does: a local vision label says what a picture looks like.
 * An embedding override means a folder description matched the file clearly
 * better than the model's folder did, so the content rule judges those.
 *
 * @param {any} file
 * @param {any[]} smartFolders
 * @returns {any|null} smart folder record
 */
function findLabelPick(file, smartFolders) {
  if (file?.analysis?.categorySource === 'embedding_override') return null;
  if (isImageFile(file) && !isClaudeAnalysis(file)) return null;
  return findTrustedLabelFolder(trustedLabel(file), smartFolders);
}

/**
 * The label that may break a tie between two folders the content already
 * matches: a trusted one, or a vision model's, local or cloud (a text model
 * that stood in for the vision model leaves its name without a provider). A
 * vision label is not used for more than that.
 *
 * @param {any} file
 * @returns {string|null}
 */
function tieBreakLabel(file) {
  const trusted = trustedLabel(file);
  if (trusted) return trusted;
  const analysis = file?.analysis && typeof file.analysis === 'object' ? file.analysis : {};
  if ((analysis.model && !analysis.provider) || isFallbackAnalysis(analysis)) return null;
  if (!isImageFile(file)) return null;
  const label =
    analysis.categorySource === 'embedding_override'
      ? analysis.llmOriginalCategory
      : analysis.category;
  return typeof label === 'string' && label.trim() ? label.trim() : null;
}

/**
 * @param {string|null} label
 * @param {any[]} smartFolders
 * @returns {any|null} smart folder record
 */
function findTrustedLabelFolder(label, smartFolders) {
  if (!label || isDefaultCategoryName(label)) return null;
  const folders = (Array.isArray(smartFolders) ? smartFolders : []).filter(
    (f) => f?.name && !f.isDefault && !isDefaultCategoryName(f.name)
  );
  return findSmartFolderNamedByLabel(label, folders);
}

/**
 * A summary includes words supplied by the model. Compare the file's own
 * text to the catch-all before letting the summary decide. The catch-all
 * can cast doubt on a match but never becomes a destination this way.
 * @param {number} score
 */
function needsTextCheck(score) {
  return score >= CONFIDENT_CONTENT_SCORE && score < OVERRIDE_FLOOR;
}

/**
 * @param {any} candidate
 * @returns {boolean}
 */
function isLearned(candidate) {
  if (!candidate) return false;
  if (candidate.method === 'learned_correction') return true;
  const memory = candidate.memoryAdjustment;
  return Boolean(memory && Number(memory.boost) > Number(memory.penalty || 0));
}

/**
 * @typedef {Object} RoutingDecision
 * @property {boolean} needsReview
 * @property {string} basis - one of ROUTING_BASIS
 * @property {string|null} reason - one of REVIEW_REASONS when needsReview
 * @property {any|null} candidate - the suggestion to route to (null when needsReview)
 * @property {{ kind: string, field?: string, value?: string }|null} nameMatch
 * @property {{ folder: string, score: number }|null} best - best content match
 * @property {{ folder: string, score: number }|null} runnerUp - next folder by content
 * @property {{ folder: string, score: number }|null} textBest - best folder for the file's own text
 * @property {{ folder: string, score: number }|null} textRunnerUp - next folder by the file's own text
 */

/**
 * Decide where a file goes, or that it needs review.
 *
 * @param {Object} params
 * @param {any} params.file
 * @param {any[]} params.ranked - final ranked suggestions (after memory and learned corrections)
 * @param {any[]} params.sourceSuggestions - canonicalized per-source suggestions, before merging
 * @param {any[]} params.smartFolders
 * @param {{ folder: string, path?: string, folderId?: string, isDefault?: boolean, score: number }[]} [params.textMatches] -
 *   Smart Folders ranked against the file's own text, best first
 * @param {boolean} [params.useLabels] - the routing mode ranks by the analysis label
 * @param {boolean} [params.labelFirst] - a trusted label picks the folder before the content does
 * @returns {RoutingDecision}
 */
function decideRouting({
  file,
  ranked,
  sourceSuggestions,
  smartFolders,
  textMatches = [],
  useLabels = true,
  labelFirst = false
}) {
  const candidates = (Array.isArray(ranked) ? ranked : []).filter(isDestinationCandidate);
  const { scores: contentScores, nonSemantic } = buildContentScores(sourceSuggestions);
  const nameMatch = findNameMatch(file, smartFolders, { useLabels });

  /** @param {any} candidate @param {number} [score] */
  const clearsContentBar = (candidate, score = contentScoreOf(contentScores, candidate)) =>
    score >= CONFIDENT_CONTENT_SCORE &&
    score - bestOtherContentScore(contentScores, candidate) >= AMBIGUOUS_MARGIN;
  /** @param {any} candidate */
  const isNamed = (candidate) => Boolean(nameMatch && isSameFolder(candidate, nameMatch.folder));

  // Content summary for logs and the review message.
  /** @type {{ key: string, score: number }[]} */
  const byContent = [...contentScores.entries()]
    .map(([key, score]) => ({ key, score }))
    .sort((a, b) => b.score - a.score);
  /** @param {{ key: string, score: number }|undefined} entry */
  const describe = (entry) => {
    if (!entry) return null;
    const match = candidates.find((c) => folderKey(c) === entry.key);
    return match ? { folder: match.folder, score: Math.round(entry.score * 100) / 100 } : null;
  };
  const best = describe(byContent[0]);
  const runnerUp = describe(byContent[1]);

  const textRanked = Array.isArray(textMatches) ? textMatches : [];
  const textBest = textRanked[0] || null;
  const textDefault = textRanked.find(isDefaultFolderSuggestion);
  const label = trustedLabel(file);

  // A model that always picks a folder cannot be trusted to opt out. It
  // still gets the independent text check when chunks are available. Keep
  // cluster and direct model recommendations separate from summary scores.
  /** @param {any} candidate */
  const isUnconfirmed = (candidate) => {
    const score = contentScoreOf(contentScores, candidate);
    if (!needsTextCheck(score)) return false;
    if (clearsContentBar(candidate, contentScoreOf(nonSemantic, candidate))) return false;
    if (label && isDefaultCategoryName(label)) return true;
    if (!textDefault) return false;
    const own = textRanked.find((match) => isSameFolder(match, candidate));
    return !own || own.score - textDefault.score < DEFAULT_MARGIN;
  };
  /** @param {any} candidate */
  const isContentConfident = (candidate) =>
    clearsContentBar(candidate) && !isUnconfirmed(candidate);
  /** @param {any} match */
  const describeText = (match) =>
    match ? { folder: match.folder, score: Math.round(match.score * 100) / 100 } : null;
  const textSummary = {
    textBest: describeText(textBest),
    textRunnerUp: describeText(textRanked[1])
  };
  // The text has to clear the same bar as a content match. Measured with
  // Qwen2.5 7B on Search Console exports: under it the text sat 0-3 points
  // nearer "Marketing" than the right folder as often as the other way round.
  const textIsConfident =
    !!textBest &&
    textBest.score >= CONFIDENT_CONTENT_SCORE &&
    textBest.score - (textRanked[1]?.score || 0) >= AMBIGUOUS_MARGIN;

  /**
   * @param {any} candidate
   * @param {string} basis
   * @returns {RoutingDecision}
   */
  const route = (candidate, basis) => ({
    needsReview: false,
    basis,
    reason: null,
    candidate,
    nameMatch: basis === ROUTING_BASIS.NAME && nameMatch ? stripFolder(nameMatch) : null,
    best,
    runnerUp,
    ...textSummary
  });

  const top = candidates[0] || null;
  // A specific extension rule is part of the user's folder definition.
  // Saved corrections still win, inferred type matches stay below content.
  const learned = candidates.find((candidate) => isLearned(candidate));
  if (nameMatch?.explicit && !isNamed(top)) {
    if (learned) return route(learned, ROUTING_BASIS.LEARNED);
    return route(
      candidates.find(isNamed) || buildNameCandidate(nameMatch, file),
      ROUTING_BASIS.NAME
    );
  }

  // The model read the file, and nothing stronger speaks against it: no
  // correction, no extension rule and no clearly better description match.
  const labelPick =
    labelFirst && !learned && !nameMatch?.explicit ? findLabelPick(file, smartFolders) : null;
  if (labelPick) {
    const picked = candidates.find((candidate) => isSameFolder(candidate, labelPick));
    // When the content says the same, keep that stronger explanation.
    if (picked && isContentConfident(picked)) return route(picked, ROUTING_BASIS.CONTENT);
    return route(
      picked || buildNameCandidate({ folder: labelPick, kind: 'label' }, file),
      ROUTING_BASIS.LABEL
    );
  }

  if (top) {
    // The folder already in front keeps its place whenever it is confident,
    // so confident matches and learned corrections route as before.
    if (top === learned) return route(top, ROUTING_BASIS.LEARNED);
    if (isContentConfident(top)) return route(top, ROUTING_BASIS.CONTENT);
    if (isNamed(top)) return route(top, ROUTING_BASIS.NAME);
  }

  if (learned) return route(learned, ROUTING_BASIS.LEARNED);

  const contentBest = byContent[0]
    ? candidates.find((candidate) => folderKey(candidate) === byContent[0].key)
    : null;
  if (contentBest && isContentConfident(contentBest)) {
    return route(contentBest, ROUTING_BASIS.CONTENT);
  }

  if (nameMatch) {
    const rankedNamed = candidates.find(isNamed);
    return route(rankedNamed || buildNameCandidate(nameMatch, file), ROUTING_BASIS.NAME);
  }

  // After the name rule, so a file a folder claims by name still goes there.
  const labelFolder = findTrustedLabelFolder(label, smartFolders);
  if (
    contentBest &&
    labelFolder &&
    isSameFolder(contentBest, labelFolder) &&
    textIsConfident &&
    isSameFolder(textBest, labelFolder)
  ) {
    return route(contentBest, ROUTING_BASIS.AGREEMENT);
  }

  const topContent = byContent[0]?.score || 0;
  // The content fits this folder well enough and only a near tie holds it
  // back. Under the bar the label would be the only evidence, so those files
  // still need the text check above.
  const tieFolder = findTrustedLabelFolder(tieBreakLabel(file), smartFolders);
  if (
    contentBest &&
    tieFolder &&
    topContent >= CONFIDENT_CONTENT_SCORE &&
    !isUnconfirmed(contentBest) &&
    isSameFolder(contentBest, tieFolder)
  ) {
    return route(contentBest, ROUTING_BASIS.AGREEMENT);
  }

  /** @type {string} */
  let reason = REVIEW_REASONS.NO_MATCH;
  if (contentBest && clearsContentBar(contentBest)) reason = REVIEW_REASONS.UNCONFIRMED;
  else if (topContent >= CONFIDENT_CONTENT_SCORE) reason = REVIEW_REASONS.AMBIGUOUS;
  else if (candidates.length > 0) reason = REVIEW_REASONS.WEAK_MATCH;
  return {
    needsReview: true,
    basis: ROUTING_BASIS.NEEDS_REVIEW,
    reason,
    candidate: null,
    nameMatch: null,
    best: best || (top ? { folder: top.folder, score: 0 } : null),
    runnerUp,
    ...textSummary
  };
}

/**
 * @param {{ folder: any, kind: string, field?: string, value?: string }} nameMatch
 */
function stripFolder(nameMatch) {
  const { kind, field, value } = nameMatch;
  return { kind, ...(field ? { field } : {}), ...(value ? { value } : {}) };
}

/**
 * A suggestion for a folder chosen by name alone. Its confidence is the
 * analysis's own, capped at NAME_ONLY_MAX_CONFIDENCE.
 *
 * @param {{ folder: any, kind: string }} nameMatch
 * @param {any} file
 */
function buildNameCandidate(nameMatch, file) {
  const folder = nameMatch.folder;
  const raw = Number(file?.analysis?.confidence);
  const own = Number.isFinite(raw) ? (raw > 1 ? raw / 100 : raw) : NAME_ONLY_MAX_CONFIDENCE;
  const confidence = Math.max(0, Math.min(NAME_ONLY_MAX_CONFIDENCE, own));
  return {
    folder: folder.name,
    path: folder.path,
    folderId: folder.id || null,
    description: folder.description || '',
    score: confidence,
    confidence,
    method: 'name_match',
    source: 'name',
    isSmartFolder: true
  };
}

module.exports = {
  modelCanAbstain,
  CONFIDENT_CONTENT_SCORE,
  AMBIGUOUS_MARGIN,
  NAME_ONLY_MAX_CONFIDENCE,
  ROUTING_BASIS,
  REVIEW_REASONS,
  needsTextCheck,
  decideRouting,
  findNameMatch,
  isDestinationCandidate
};
