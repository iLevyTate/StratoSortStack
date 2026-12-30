// @ts-check
/**
 * Answer numerical questions from the cells of retrieved workbooks. The index
 * contains abbreviated, whitespace-joined text. It cannot establish which
 * number belongs to which column, or whether all rows were included.
 */
const fs = require('fs/promises');
const path = require('path');
const {
  getCanonicalFileId,
  validateFileOperationPath
} = require('../../../shared/pathSanitization');

const MAX_FILES = 8;
const MAX_ROWS = 20000;
const MAX_CELLS = 150000;
const MAX_ANSWERS = 12;

/** @typedef {{id: string, fileId: string, name: string, path: string}} Source */
/** @typedef {{text: string, citations: string[]}} Answer */
/** @typedef {{documentAnswer: Answer[],modelAnswer: {text:string}[],followUps:string[]}} Result */
/** @typedef {{index: number, name: string, key: string}} Column */

/**
 * Includes formats this module cannot open, such as CSV and older Excel: their
 * indexed text has the same column and row problem.
 * @param {{ name?: string, path?: string }} source
 */
function isSpreadsheet(source) {
  return /\.(xlsx|xls|xlsm|ods|csv|tsv)$/i.test(source.path || source.name || '');
}

// Workbook content is untrusted. It cannot supply citation markers, links or
// multiple lines in an answer. Keep the actual stable source id separate.
/** @param {unknown} value */
function label(value) {
  return String(value ?? '')
    .replace(/[\p{Cc}\p{Cf}[\]<>]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

/** @param {string} value */
function words(value) {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** @param {string} text @param {string} term */
function mentions(text, term) {
  return term.length > 0 && (' ' + text + ' ').includes(' ' + term + ' ');
}

/** @param {string} query */
function operationFor(query) {
  const operations = [
    ['maximum', /\b(most|highest|largest|greatest|top|max(?:imum)?)\b/.test(query)],
    ['minimum', /\b(fewest|lowest|smallest|least|min(?:imum)?)\b/.test(query)],
    ['sum', /\b(sum|total|combined|altogether)\b/.test(query)],
    ['average', /\b(mean|average|avg)\b/.test(query)]
  ].filter(([, ok]) => ok);
  if (operations.length > 1) return 'ambiguous';
  return operations.length ? String(operations[0][0]) : 'lookup';
}

/** @param {number} n */
function columnLetter(n) {
  let letters = '';
  for (; n > 0; n = Math.floor((n - 1) / 26))
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  return letters;
}

/**
 * Only reopen a local workbook matching a retrieved index identity. Paths
 * never come from the question, a citation, or a model response. Do not
 * follow a link to a different file after indexing.
 * @param {Source} source
 */
async function openWorkbook(source) {
  const file = source.path;
  if (
    !file ||
    !/\.xlsx$/i.test(file) ||
    source.fileId !== getCanonicalFileId(file) ||
    !/^doc-\d+$/.test(source.id)
  )
    return null;
  const checked = await validateFileOperationPath(file, {
    requireExists: true,
    checkSymlinks: true,
    requireAbsolute: true,
    disallowUNC: true,
    disallowUrlSchemes: true,
    allowFileUrl: false
  });
  if (!checked.valid || getCanonicalFileId(await fs.realpath(file)) !== source.fileId) return null;
  const before = await fs.lstat(file);
  if (!before.isFile() || before.size > 4 * 1024 * 1024) return null;
  const { assertZipUncompressedCap } = require('../../analysis/documentExtractors');
  await assertZipUncompressedCap(file, 'XLSX', { maxUncompressedBytes: 16 * 1024 * 1024 });
  const book = await require('xlsx-populate').fromFileAsync(file);
  const after = await fs.lstat(file);
  if (before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs)
    return null;
  return book;
}

/**
 * A label such as "Top queries" can be requested as "search queries".
 * Match the grouping heading separately from the requested numeric column.
 * @param {string} question
 * @param {string} heading
 */
function matchesGrouping(question, heading) {
  const group = heading.replace(/^top /, '');
  const singular = (/** @type {string} */ word) => word.replace(/ies$/, 'y').replace(/s$/, '');
  return group && question.split(' ').some((token) => singular(token) === singular(group));
}

// Only consume terms we can account for. Silently dropping a date, country
// or other filter would turn a scoped calculation into a whole-sheet total.
const CONNECTIVES = new Set(
  (
    'a all an across and are as at by calculate can did do does each find for from get gets give ' +
    'got had has have how in is many me much my of on please received search sheet sheets show ' +
    'spreadsheet spreadsheets the these this to value values was were what which with workbook ' +
    'workbooks you exports export console earned sold number tell'
  ).split(' ')
);

/**
 * @param {string} question
 * @param {Column} metric
 * @param {Column | undefined} group
 * @param {string} [rowTitle]
 */
function fullyUnderstood(question, metric, group, rowTitle = '') {
  let remaining = ' ' + question + ' ';
  if (rowTitle) remaining = remaining.replace(' ' + words(rowTitle) + ' ', ' ');
  remaining = remaining.replace(' ' + metric.key + ' ', ' ');
  return remaining
    .trim()
    .split(' ')
    .every(
      (token) =>
        !token ||
        CONNECTIVES.has(token) ||
        operationFor(token) !== 'lookup' ||
        (group && matchesGrouping(token, group.key))
    );
}

/**
 * Only complete, rectangular tables with unambiguous headers qualify.
 * Read the real cells rather than parsing a whitespace-delimited snippet.
 * Return each sheet separately: exports can overlap in date range.
 * @param {any} sheet
 * @param {Source} source
 * @param {string} question
 * @param {string} operation
 * @param {{remaining: number}} budget
 * @returns {Answer[]}
 */
function calculate(sheet, source, question, operation, budget) {
  if (sheet.hidden()) return [];
  const range = sheet.usedRange();
  if (!range) return [];
  const first = range.startCell();
  const last = range.endCell();
  const header = first.rowNumber();
  const end = last.rowNumber();
  const width = last.columnNumber() - first.columnNumber() + 1;
  const height = end - header;
  budget.remaining -= (height + 1) * width;
  if (height < 1 || height > MAX_ROWS || width > 100 || budget.remaining < 0) return [];

  // A filtered table can contain hidden winners. Never expose those cells
  // or claim a whole-table result from just the remaining visible rows.
  for (let row = header; row <= end; row++) {
    const record = sheet.row(row);
    if (record.hidden() || record.height() === 0) return [];
  }
  /** @type {Column[]} */
  const columns = [];
  for (let index = first.columnNumber(); index <= last.columnNumber(); index++) {
    const column = sheet.column(index);
    if (column.hidden() || column.width() === 0) return [];
    const cell = sheet.cell(header, index);
    const value = cell.value();
    if (cell.formula() || typeof value !== 'string' || value.length > 160) return [];
    const key = words(value);
    if (!key || columns.some((col) => col.key === key)) return [];
    columns.push({ index, name: label(value), key });
  }
  const fields = columns.filter((col) => mentions(question, col.key));
  const numeric = fields.filter(
    (col) => typeof sheet.cell(header + 1, col.index).value() === 'number'
  );
  if (numeric.length !== 1) return [];
  const metric = numeric[0];
  const dimensions = columns.filter((c) => c !== metric && matchesGrouping(question, c.key));
  if (dimensions.length > 1) return [];
  const labels = columns.filter((c) => typeof sheet.cell(header + 1, c.index).value() === 'string');
  if (!dimensions.length && labels.length > 1 && operation === 'lookup') return [];
  const group = dimensions[0] || labels[0] || columns.find((c) => c !== metric);
  if (!group && operation === 'lookup') return [];

  if (operation !== 'lookup' && !fullyUnderstood(question, metric, group)) return [];

  const { xlsxCellNumberFormat, xlsxFormatKind } = require('../../analysis/documentExtractors');
  const formats = new Map();
  /** @type {Array<{row:number, title:string, value:number}>} */
  const rows = [];
  /** @type {boolean | undefined} */
  let percent;
  for (let row = header + 1; row <= end; row++) {
    const cell = sheet.cell(row, metric.index);
    const value = cell.value();
    const key = group ? sheet.cell(row, group.index) : null;
    const heading = key?.value();
    if (value == null && heading == null && !cell.formula() && !key?.formula()) {
      // A blank spacer is harmless. Data in another column is a record
      // with missing information and cannot be silently left out.
      if (
        columns.some(({ index }) => {
          const other = sheet.cell(row, index);
          return other.value() != null || other.formula();
        })
      )
        return [];
      continue;
    }
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      Math.abs(value) > Number.MAX_SAFE_INTEGER ||
      cell.formula() ||
      key?.formula()
    )
      return [];
    if (group && typeof heading !== 'string' && typeof heading !== 'number') return [];
    const title = group ? label(heading) : 'Row ' + row;
    if (!title || String(heading).length > 160 || /^(grand )?(sub)?totals?$/i.test(title))
      return [];
    const format = xlsxCellNumberFormat(cell, formats);
    if (xlsxFormatKind(format)) return [];
    const isPercent = Boolean(format?.includes('%'));
    if (percent !== undefined && isPercent !== percent) return [];
    percent = isPercent;
    rows.push({ row, title, value });
  }
  if (!rows.length) return [];

  const column = columnLetter(metric.index);
  const location = label(path.basename(source.path)) + ', ' + label(sheet.name()) + '!' + column;
  /** @param {string} text @param {string} address */
  const cite = (text, address) => ({
    text: text + ' (' + location + address + ') [' + source.id + ']',
    citations: [source.id]
  });
  /** @param {number} value */
  const display = (value) =>
    String(Number((value * (percent ? 100 : 1)).toPrecision(15))) +
    (percent ? '%' : '') +
    ' ' +
    metric.name.toLowerCase();
  if (operation === 'sum' || operation === 'average') {
    const total = rows.reduce((t, x) => t + x.value, 0);
    if (
      !Number.isFinite(total) ||
      Math.abs(total) > Number.MAX_SAFE_INTEGER ||
      (percent && operation === 'sum')
    )
      return [];
    const amount = operation === 'sum' ? total : total / rows.length;
    return [
      cite(
        (operation === 'sum' ? 'Total' : 'Average') + ' — ' + display(amount),
        rows[0].row + ':' + column + rows[rows.length - 1].row
      )
    ];
  }
  let matches;
  if (operation === 'lookup') {
    matches = rows.filter((x) => mentions(question, words(x.title)));
    if (matches.length !== 1 || !fullyUnderstood(question, metric, group, matches[0].title))
      return [];
  } else {
    const compare = operation === 'maximum' ? Math.max : Math.min;
    const best = rows.reduce((v, r) => compare(v, r.value), rows[0].value);
    matches = rows.filter((r) => r.value === best);
  }
  if (matches.length > MAX_ANSWERS) return [];
  return matches.map((r) => cite(r.title + ' — ' + display(r.value), String(r.row)));
}

/**
 * null leaves regular chat alone. Once a workbook calculation is requested,
 * inability to establish the cell references must never lead to model guesses.
 * An empty `documentAnswer` says so; the caller may still answer from the
 * other files, without the spreadsheets.
 * @param {string} query
 * @param {Source[]} sources
 * @param {AbortSignal} [signal]
 * @returns {Promise<Result | null>}
 */
async function answerSpreadsheetQuestion(query, sources, signal) {
  const files = sources.filter(isSpreadsheet);
  if (!files.length) return null;
  const question = words(query);
  const op = operationFor(question);
  // Retrieving a workbook for a narrative request is common. A metric in a
  // document title is insufficient evidence that the user wants arithmetic.
  if (
    /\b(most|least) (relevant|important|recent|useful|interesting)\b/.test(question) ||
    /\b(how many|number of|count) (documents?|files?|workbooks?|spreadsheets?)\b/.test(question) ||
    (op === 'lookup' &&
      /\b(summari[sz]e|summary|describe|explain|overview|trends?)\b/.test(question))
  )
    return null;
  const numeric =
    /\b(how many|how much|value|number of|clicks?|impressions?|revenue|sales|count|amount|price|amounts?|profit|costs?|units|balance|score|quantity)\b/.test(
      question
    );
  if (
    !numeric &&
    (op === 'lookup' ||
      /\b(relevant|important|recent|useful|interesting|documents?|files?)\b/.test(question))
  )
    return null;
  /** @type {Result} */
  const unavailable = {
    documentAnswer: [],
    modelAnswer: [
      {
        text: 'I could not verify a single numeric column and the matching rows. Select an Excel workbook and specify the column and row label, or ask for a total, average, highest or lowest value.'
      }
    ],
    followUps: []
  };
  if (
    files.length > MAX_FILES ||
    op === 'ambiguous' ||
    /\b(except|excluding|between|where|before|after|during|last|by|per|grouped|top \d+)\b/.test(
      question
    )
  )
    return unavailable;
  /** @type {Answer[]} */
  const answers = [];
  let incomplete = false;
  const budget = { remaining: MAX_CELLS };
  for (const file of files) {
    signal?.throwIfAborted();
    try {
      const workbook = await openWorkbook(file);
      if (!workbook || workbook.sheets().length > 30) {
        incomplete = true;
        continue;
      }
      for (const sheet of workbook.sheets()) {
        answers.push(...calculate(sheet, file, question, op, budget));
        if (answers.length > MAX_ANSWERS || budget.remaining < 0) return unavailable;
      }
    } catch {
      incomplete = true;
    }
  }
  signal?.throwIfAborted();
  if (!answers.length) return unavailable;
  return {
    documentAnswer: answers,
    modelAnswer: incomplete
      ? [{ text: 'Only verified sheets are shown. Some retrieved workbooks could not be checked.' }]
      : [],
    followUps: []
  };
}

module.exports = { answerSpreadsheetQuestion, isSpreadsheet };
