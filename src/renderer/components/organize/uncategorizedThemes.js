// @ts-check
/**
 * Find a theme that recurs among uncategorized files, so the Organize screen
 * can offer "Create a Smart Folder for <theme>".
 *
 * The first version grouped on one field (vendor, organization, entity,
 * sender, project or category) by exact text. For a file whose contents could
 * not be read that field is the file's own name, so every file formed its own
 * group and no suggestion ever appeared. Files are now grouped on two
 * signals: a named entity the analysis found (skipping ones that are just the
 * file name or a generic category), and a keyword several files share.
 */

import { isUncategorizedFolder } from '../../../shared/uncategorizedFolder';
import { THRESHOLDS } from '../../../shared/performanceConstants';

/** A group needs at least this many files before it is offered. */
export const THEME_MIN_FILES = 3;

// Words that describe a file's form, not its subject: grouping on them would
// offer folders like "Pdf" or "Document".
const GENERIC_WORDS = new Set([
  'archive',
  'document',
  'documents',
  'file',
  'files',
  'image',
  'images',
  'photo',
  'picture',
  'graphic',
  'text',
  'misc',
  'other',
  'unknown',
  'uncategorized',
  'default',
  'zip',
  'pdf',
  'png',
  'jpg',
  'jpeg',
  'svg',
  'gif',
  'webp',
  'docx',
  'doc',
  'xlsx',
  'pptx',
  'txt',
  'md',
  'html',
  'mp3',
  'mp4',
  'mov',
  'wav'
]);

/** @param {unknown} value */
function normalize(value) {
  return typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, ' ') : '';
}

/** "Tiller Template (3).xlsx" -> "tiller template 3" */
function fileStem(/** @type {any} */ file) {
  const name = String(file?.name || file?.path || '')
    .split(/[\\/]/)
    .pop();
  return normalize(String(name || '').replace(/\.[^.]+$/, '')).replace(/[^\p{L}\p{N}]+/gu, ' ');
}

/** @param {string} key */
function isUsableKey(key) {
  return key.length >= 3 && !GENERIC_WORDS.has(key) && !/^\d+$/.test(key);
}

/** @param {string} label */
function toDisplayName(label) {
  const trimmed = String(label).trim();
  // Keep the analysis's own casing ("ACME", "AcmeProject"); capitalize a
  // lowercase keyword so it reads as a folder name.
  return trimmed === trimmed.toLowerCase()
    ? trimmed.charAt(0).toUpperCase() + trimmed.slice(1)
    : trimmed;
}

/**
 * The entity the analysis named for a file, or null when it only restates
 * the file's name or a generic category.
 * @param {any} file
 * @returns {{ key: string, label: string } | null}
 */
function entityOf(file) {
  const analysis = file?.analysis;
  if (!analysis || typeof analysis !== 'object') return null;
  const stem = fileStem(file);
  for (const field of ['vendor', 'organization', 'entity', 'sender', 'project']) {
    const raw = analysis[field];
    const key = normalize(raw);
    if (!key || !isUsableKey(key)) continue;
    // A fallback analysis sets project to the file's own name.
    if (key.replace(/[^\p{L}\p{N}]+/gu, ' ') === stem) continue;
    return { key, label: String(raw) };
  }
  return null;
}

/**
 * @param {any} file
 * @returns {Map<string, string>} keyword key -> label, once per file
 */
function keywordsOf(file) {
  const analysis = file?.analysis;
  const list = [
    ...(Array.isArray(analysis?.keywords) ? analysis.keywords : []),
    ...(Array.isArray(analysis?.tags) ? analysis.tags : [])
  ];
  /** @type {Map<string, string>} */
  const found = new Map();
  for (const raw of list) {
    const key = normalize(raw);
    if (key && isUsableKey(key) && !found.has(key)) found.set(key, String(raw));
  }
  return found;
}

/**
 * The largest recurring theme among `files`, or null when none reaches
 * THEME_MIN_FILES. A named entity wins a tie with a keyword: it is the more
 * specific signal.
 *
 * @param {any[]} files - Uncategorized files with their `analysis`
 * @returns {{ displayName: string, files: any[], source: 'entity' | 'keyword' } | null}
 */
export function findRecurringTheme(files) {
  /** @type {Map<string, { label: string, files: any[], source: 'entity' | 'keyword' }>} */
  const groups = new Map();
  /**
   * @param {string} id
   * @param {string} label
   * @param {any} file
   * @param {'entity' | 'keyword'} source
   */
  const add = (id, label, file, source) => {
    const group = groups.get(id) || { label, files: [], source };
    if (!group.files.includes(file)) group.files.push(file);
    // An entity's spelling ("Stratosort") reads better than a keyword's.
    if (source === 'entity' && group.source !== 'entity') {
      group.source = 'entity';
      group.label = label;
    }
    groups.set(id, group);
  };

  // One tally per term, whichever field named it: "Stratosort" as one file's
  // entity and another's keyword is the same theme.
  for (const file of Array.isArray(files) ? files : []) {
    const entity = entityOf(file);
    if (entity) add(entity.key, entity.label, file, 'entity');
    for (const [key, label] of keywordsOf(file)) {
      if (key !== entity?.key) add(key, label, file, 'keyword');
    }
  }

  /** @type {{ label: string, files: any[], source: 'entity' | 'keyword' } | null} */
  let best = null;
  for (const group of groups.values()) {
    if (group.files.length < THEME_MIN_FILES) continue;
    if (
      !best ||
      group.files.length > best.files.length ||
      (group.files.length === best.files.length &&
        group.source === 'entity' &&
        best.source === 'keyword')
    ) {
      best = group;
    }
  }
  return best
    ? { displayName: toDisplayName(best.label), files: best.files, source: best.source }
    : null;
}

/** A closest-folder group needs at least this many files before it is offered. */
export const CLOSEST_MIN_FILES = 2;

/**
 * How far a held file's closest folder must lead the next one to count toward
 * the offer: the margin the engine uses to call two folders a tie. With the
 * local model, Search Console exports came closest to Marketing by 1 to 5
 * points over their own folder; a one-click offer must not rest on a tie.
 */
export const CLOSEST_MIN_LEAD = THRESHOLDS.CONFIDENCE_CALIBRATION?.NO_SPREAD_THRESHOLD ?? 0.03;

/** @param {any} engine */
function leadsClearly(engine) {
  const closest = engine?.reviewClosestScore;
  const runnerUp = engine?.reviewRunnerUpScore;
  if (typeof closest !== 'number' || typeof runnerUp !== 'number') return true;
  return closest - runnerUp >= CLOSEST_MIN_LEAD;
}

/**
 * The largest group of files held for review whose closest Smart Folder is
 * the same live folder, or null when none reaches CLOSEST_MIN_FILES.
 *
 * A file is held when no folder was a confident match, yet the right folder
 * is often the closest one: short exports (a few hundred characters of
 * columns and numbers) score low against a short folder description. Offering
 * the closest folder for the whole group turns many single corrections into
 * one choice. Nothing moves until the user moves the files. A file whose
 * closest folder only ties the next one (CLOSEST_MIN_LEAD) is left out.
 *
 * @param {any[]} files - files the Organize screen lists as uncategorized
 * @param {(file: any) => any} resolveDestination - the grid's destination resolver
 * @param {any[]} smartFolders - the live Smart Folders
 * @returns {{ folder: any, files: any[] } | null}
 */
export function findClosestFolderGroup(files, resolveDestination, smartFolders) {
  if (typeof resolveDestination !== 'function') return null;
  const folders = (Array.isArray(smartFolders) ? smartFolders : []).filter(
    (folder) => folder?.name && !isUncategorizedFolder(folder)
  );
  /** @type {Map<any, { folder: any, files: any[] }>} */
  const groups = new Map();
  for (const file of Array.isArray(files) ? files : []) {
    const routing = resolveDestination(file);
    if (routing?.source !== 'review' || routing.engine?.reviewReason === 'unconfirmed') continue;
    const name = normalize(routing.engine?.reviewClosest);
    if (!name || !leadsClearly(routing.engine)) continue;
    const folder = folders.find((candidate) => normalize(candidate.name) === name);
    if (!folder) continue;
    const group = groups.get(folder) || { folder, files: [] };
    group.files.push(file);
    groups.set(folder, group);
  }
  /** @type {{ folder: any, files: any[] } | null} */
  let best = null;
  for (const group of groups.values()) {
    if (group.files.length < CLOSEST_MIN_FILES) continue;
    if (!best || group.files.length > best.files.length) best = group;
  }
  return best;
}
