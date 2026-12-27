// @ts-check
/**
 * Prompt for the Smart Folder "write a description" button.
 *
 * Files are matched to folders by what they are about, so the description has
 * to say that, and say it apart from the user's other folders. Given only the
 * folder name, the model wrote generic text ("Contains files related to 3D
 * print") that ties with every neighbouring folder. With the names of files
 * already in the folder and the other folders' descriptions, it can say what
 * belongs here and what does not.
 */

const { TRUNCATION } = require('../../shared/performanceConstants');
const { isUncategorizedFolder } = require('../../shared/uncategorizedFolder');

const MAX_SAMPLE_FILES = 25;
const MAX_OTHER_FOLDERS = 20;
const MAX_NAME_CHARS = 80;
const MAX_OTHER_DESCRIPTION_CHARS = 160;

/**
 * One line of untrusted text for the prompt: no line breaks or quotes, capped.
 * @param {unknown} value
 * @param {number} max
 * @returns {string}
 */
function oneLine(value, max) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\r\n\t"]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/**
 * @param {{
 *   folderName: string,
 *   sampleFileNames?: unknown[],
 *   otherFolders?: Array<{ name?: unknown, description?: unknown }>,
 *   existingDescription?: string,
 *   maxChars?: number
 * }} input
 *   With `existingDescription`, the model is asked only for a sentence to add
 *   after the user's own words, at most `maxChars` long; their words are kept
 *   as written by the caller.
 * @returns {string}
 */
function buildFolderDescriptionPrompt({
  folderName,
  sampleFileNames = [],
  otherFolders = [],
  existingDescription = '',
  maxChars = TRUNCATION.PROMPT_FOLDER_DESCRIPTION_MAX
}) {
  const name = oneLine(folderName, MAX_NAME_CHARS);
  const existing = oneLine(existingDescription, TRUNCATION.PROMPT_FOLDER_DESCRIPTION_MAX);

  const files = (Array.isArray(sampleFileNames) ? sampleFileNames : [])
    .map((file) => oneLine(file, MAX_NAME_CHARS))
    .filter(Boolean)
    .slice(0, MAX_SAMPLE_FILES);

  // The catch-all takes what no other folder does; contrasting with it
  // would only add a pointless "Not uncategorized files" clause.
  const others = (Array.isArray(otherFolders) ? otherFolders : [])
    .filter((folder) => !isUncategorizedFolder({ name: folder?.name }))
    .map((folder) => ({
      name: oneLine(folder?.name, MAX_NAME_CHARS),
      description: oneLine(folder?.description, MAX_OTHER_DESCRIPTION_CHARS)
    }))
    .filter((folder) => folder.name && folder.name.toLowerCase() !== name.toLowerCase())
    .slice(0, MAX_OTHER_FOLDERS);

  const lines = existing
    ? [
        `You are helping organize files on a computer. The user wrote this description for a folder called "${name}":`,
        existing,
        `Write one short sentence (under ${maxChars} characters) to add after it. Their description is correct: do not repeat, rephrase or contradict it. Add what it is missing, such as what the files are about or show, or what does not belong here.`
      ]
    : [
        `You are helping organize files on a computer. Write a description (1-2 sentences, under ${maxChars} characters) for a folder called "${name}".`
      ];
  lines.push(
    'An AI reads this description to decide which files belong in the folder. It judges a file by what the file is about or shows, not by its file type.',
    'Say what the files are about or show: subjects, kinds of documents, images or projects. Name file types only after that, if they matter.',
    'Do not make up company names, project names or other details that are not given below.',
    'Return plain text only (no markdown, no quotes, no bullet points).'
  );

  if (files.length > 0) {
    lines.push(
      '',
      'Files already in this folder (names only). Describe what they have in common; do not list them:',
      ...files.map((file) => `- ${file}`)
    );
  }

  if (others.length > 0) {
    lines.push(
      '',
      'The user has these other folders. Make this description clearly different from them. If one covers a similar subject, end with a short "Not ..." clause naming what goes there instead:',
      ...others.map((folder) =>
        folder.description ? `- ${folder.name}: ${folder.description}` : `- ${folder.name}`
      )
    );
  }

  lines.push(
    '',
    existing
      ? 'Example: after "Bills and invoices from suppliers.", add "Includes amounts due and payment dates; not receipts for personal purchases."'
      : 'Example for "Invoices": "Bills and invoices from suppliers and contractors, with amounts due and payment dates. Not receipts for personal purchases."',
    '',
    existing
      ? `Now write the sentence to add for "${name}":`
      : `Now write the description for "${name}":`
  );

  return lines.join('\n');
}

module.exports = {
  buildFolderDescriptionPrompt,
  MAX_SAMPLE_FILES
};
