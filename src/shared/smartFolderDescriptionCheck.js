// @ts-check
/**
 * Smart Folder description check.
 *
 * The AI picks a folder for a file by reading each folder's name and
 * description. A folder with no description, a few words, a description cut
 * off before the AI sees the end, one that reads like another folder's, or
 * one that only lists file types leaves it guessing, and similar files end up
 * split between folders. This gives the user a plain warning for each of
 * those. It never blocks a save.
 *
 * Also decides whether the AI description button writes a whole description
 * or adds to the user's own (isPlaceholderDescription, appendToDescription).
 *
 * Shared by the Add Smart Folder dialog, the Smart Folder editor and the
 * description IPC handler.
 */

const { TRUNCATION } = require('./performanceConstants');

const SHORT_WORD_COUNT = 4;
const SIMILAR_MIN_WORDS = 3;
const SIMILAR_THRESHOLD = 0.5;
const FILE_TYPES_MIN = 2;
// A dotted extension such as ".stl" or "(.pdf", at the start or after a space,
// comma, bracket or slash. Not the dot in "v1.2" or "example.com".
const EXTENSION_PATTERN = /(?:^|[\s,(/])\.[a-z0-9]{1,5}(?![a-z0-9])/gi;

// Words that only describe a file's format, or say nothing about its subject.
const FORMAT_WORDS = new Set([
  'any',
  'all',
  'type',
  'types',
  'format',
  'formats',
  'extension',
  'extensions',
  'related',
  'kind',
  'kinds'
]);

// Words that say nothing about which files belong in a folder.
const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'this',
  'that',
  'files',
  'file',
  'folder',
  'smart',
  'data',
  'documents',
  'other'
]);

/**
 * @typedef {{ code: 'missing' | 'short' | 'long' | 'similar' | 'file_types', message: string }} DescriptionIssue
 * @typedef {{ name?: unknown, description?: unknown }} FolderLike
 */

/**
 * @param {unknown} value
 * @returns {string}
 */
const text = (value) => (typeof value === 'string' ? value.trim() : '');

/**
 * True when the description is empty or the "Smart folder for <name>"
 * template filled in when the user left it blank.
 * @param {string} name
 * @param {string} description
 */
function isMissing(name, description) {
  if (!description) return true;
  return description.toLowerCase() === `smart folder for ${name}`.toLowerCase();
}

/**
 * Lowercased words of three or more letters or digits, minus STOP_WORDS.
 * @param {string} description
 * @returns {Set<string>}
 */
function contentWords(description) {
  const words = description.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [];
  return new Set(words.filter((word) => !STOP_WORDS.has(word)));
}

/**
 * True when the description is mostly a list of file extensions, such as
 * "Any .wav, .flac, .mp3 or other audio file type". Files are matched by
 * what they are about, so a render, photo or PDF of the same subject would not
 * match it. Needs at least FILE_TYPES_MIN dotted extensions, and more of them
 * than words about the subject.
 * @param {string} description
 */
function isMostlyFileTypes(description) {
  const extensions = description.match(EXTENSION_PATTERN) || [];
  if (extensions.length < FILE_TYPES_MIN) return false;
  const withoutExtensions = description.replace(EXTENSION_PATTERN, ' ');
  let subjectWords = 0;
  for (const word of contentWords(withoutExtensions)) {
    if (!FORMAT_WORDS.has(word)) subjectWords += 1;
  }
  return extensions.length > subjectWords;
}

/**
 * Share of words two sets have in common (Jaccard index).
 * @param {Set<string>} a
 * @param {Set<string>} b
 */
function overlap(a, b) {
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  const union = a.size + b.size - shared;
  return union === 0 ? 0 : shared / union;
}

/**
 * Warnings for one folder's description. `otherFolders` are the user's other
 * Smart Folders (not this one), compared for look-alike descriptions.
 * @param {{ name?: unknown, description?: unknown, otherFolders?: unknown, maxChars?: number }} input
 * @returns {DescriptionIssue[]}
 */
function checkFolderDescription({
  name,
  description,
  otherFolders = [],
  maxChars = TRUNCATION.PROMPT_FOLDER_DESCRIPTION_MAX
}) {
  const folderName = text(name);
  const desc = text(description);

  if (isMissing(folderName, desc)) {
    return [
      {
        code: 'missing',
        message:
          'Add a description. Without one, the AI only has the folder name to go on. Say what belongs here, for example: "Bills and invoices from suppliers".'
      }
    ];
  }

  /** @type {DescriptionIssue[]} */
  const issues = [];
  const wordCount = desc.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
  if (wordCount < SHORT_WORD_COUNT) {
    issues.push({
      code: 'short',
      message:
        'This description is short. Name the kinds of files that belong here, and what does not.'
    });
  }

  if (desc.length > maxChars) {
    issues.push({
      code: 'long',
      message: `Only the first ${maxChars} characters reach the AI. Put the most telling words first.`
    });
  }

  if (isMostlyFileTypes(desc)) {
    issues.push({
      code: 'file_types',
      message:
        'This mostly lists file types. The AI sorts by what a file is about, so a photo, render or PDF of the same thing will not match. Say what the files are about, then the types.'
    });
  }

  const words = contentWords(desc);
  if (words.size >= SIMILAR_MIN_WORDS && Array.isArray(otherFolders)) {
    let closest = null;
    let closestScore = 0;
    for (const other of /** @type {FolderLike[]} */ (otherFolders)) {
      const otherName = text(other?.name);
      const otherDesc = text(other?.description);
      if (!otherName || isMissing(otherName, otherDesc)) continue;
      const otherWords = contentWords(otherDesc);
      if (otherWords.size < SIMILAR_MIN_WORDS) continue;
      const score = overlap(words, otherWords);
      if (score >= SIMILAR_THRESHOLD && score > closestScore) {
        closest = otherName;
        closestScore = score;
      }
    }
    if (closest) {
      issues.push({
        code: 'similar',
        message: `This reads much like "${closest}". Say what makes them different, or similar files may be split between the two.`
      });
    }
  }

  return issues;
}

/**
 * The description used when the AI cannot write one.
 * @param {unknown} name
 * @returns {string}
 */
function templateDescription(name) {
  const folderName = text(name) || 'this folder';
  return `Contains files related to ${folderName}. Store documents and media that belong to this category.`;
}

/**
 * True when a description holds nothing of the user's own: empty, the
 * "Smart folder for <name>" text filled in at save, or templateDescription.
 * The AI button writes a whole description over these, and adds to anything
 * else.
 * @param {unknown} name
 * @param {unknown} description
 */
function isPlaceholderDescription(name, description) {
  const folderName = text(name);
  const desc = text(description);
  return (
    isMissing(folderName, desc) ||
    desc.toLowerCase() === templateDescription(folderName).toLowerCase()
  );
}

/**
 * The user's description with the AI's sentence after it. Their words are
 * kept exactly; a full stop is added first when they did not end with one.
 * @param {unknown} current
 * @param {unknown} addition
 * @returns {string}
 */
function appendToDescription(current, addition) {
  const base = text(current);
  const extra = text(addition);
  if (!extra) return base;
  if (!base) return extra;
  return `${/[.!?;:]$/.test(base) ? base : `${base}.`} ${extra}`;
}

module.exports = {
  checkFolderDescription,
  templateDescription,
  isPlaceholderDescription,
  appendToDescription
};
