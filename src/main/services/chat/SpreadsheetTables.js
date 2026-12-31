// @ts-check
/**
 * Read a retrieved spreadsheet from disk as a grid of typed cells. The index
 * holds abbreviated, whitespace-joined text, which cannot say which number
 * belongs to which column or whether every row is there.
 *
 * Anything doubtful is declined rather than repaired: a shifted column would
 * become a wrong figure with a convincing cell reference.
 */
const fs = require('fs/promises');
const {
  getCanonicalFileId,
  validateFileOperationPath
} = require('../../../shared/pathSanitization');

const MAX_ROWS = 20000;
const MAX_COLUMNS = 100;
const MAX_SHEETS = 30;
const MAX_FILE_BYTES = 4 * 1024 * 1024;

/** @typedef {{id: string, fileId: string, name: string, path: string, extractedText?: string}} Source */
/**
 * `shown` is the cell as the file writes it. `value` is NaN when it can be
 * quoted but not calculated with. A leading or trailing `unit` is a currency
 * mark or %.
 * @typedef {{
 *   kind: 'text'|'number'|'blank'|'formula'|'other',
 *   shown: string, value: number, places: number, unit: string, unitFirst: boolean
 * }} Cell
 */
/** @typedef {{sheet: string, top: number, left: number, rows: Cell[][]}} Table */
/** @typedef {{tables: Table[], complete: boolean}} Sheets */
/** @typedef {{remaining: number}} Budget */

/** @param {Cell['kind']} kind @param {string} [shown] @returns {Cell} */
const plain = (kind, shown = '') => ({
  kind,
  shown,
  value: NaN,
  places: 0,
  unit: '',
  unitFirst: false
});

/**
 * Paths never come from the question, a citation or a model response. Do not
 * follow a link to a different file after indexing, or trust a file that
 * changes while it is read.
 * @template T
 * @param {Source} source
 * @param {(file: string) => Promise<T>} read
 * @returns {Promise<T | null>}
 */
async function readIndexedFile(source, read) {
  const file = source.path;
  if (!file || source.fileId !== getCanonicalFileId(file) || !/^doc-\d+$/.test(source.id)) {
    return null;
  }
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
  if (!before.isFile() || before.size > MAX_FILE_BYTES) return null;
  const content = await read(file);
  const after = await fs.lstat(file);
  if (before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
    return null;
  }
  return content;
}

/** @param {number} height @param {number} width @param {Budget} budget */
function fits(height, width, budget) {
  budget.remaining -= height * width;
  return height > 1 && height <= MAX_ROWS + 1 && width <= MAX_COLUMNS && budget.remaining >= 0;
}

/** The currency mark in a format such as [$€-2] #,##0.00. @param {string | null} format */
function currencyOf(format) {
  const match = /\[\$([^\]-]+)|(\p{Sc})/u.exec(format || '');
  return match ? (match[1] || match[2]).trim() : '';
}

/**
 * A filtered sheet can hide the winning row, so a sheet with anything hidden
 * is left out whole.
 * @param {any} book
 * @param {any} sheet
 * @param {Budget} budget
 * @returns {Table | null}
 */
function readSheet(book, sheet, budget) {
  const range = sheet.hidden() ? null : sheet.usedRange();
  if (!range) return null;
  const top = range.startCell().rowNumber();
  const left = range.startCell().columnNumber();
  const bottom = range.endCell().rowNumber();
  const right = range.endCell().columnNumber();
  if (!fits(bottom - top + 1, right - left + 1, budget)) return null;
  for (let row = top; row <= bottom; row++) {
    if (sheet.row(row).hidden() || sheet.row(row).height() === 0) return null;
  }
  for (let column = left; column <= right; column++) {
    if (sheet.column(column).hidden() || sheet.column(column).width() === 0) return null;
  }

  const {
    formatXlsxCellValue,
    readXlsxDate1904,
    xlsxCellNumberFormat,
    xlsxFormatKind
  } = require('../../analysis/documentExtractors');
  const XLSX = require('xlsx-populate');
  const date1904 = readXlsxDate1904(book);
  const formats = new Map();
  /** @param {any} cell @returns {Cell} */
  const read = (cell) => {
    if (cell.formula()) return plain('formula');
    const value = cell.value();
    if (value === null || value === undefined || value === '') return plain('blank');
    if (typeof value === 'string') return plain('text', value);
    if (typeof value !== 'number' || !(Math.abs(value) <= Number.MAX_SAFE_INTEGER)) {
      return plain('other');
    }
    const format = xlsxCellNumberFormat(cell, formats);
    const kind = xlsxFormatKind(format);
    if (kind === 'date') {
      return plain('text', String(formatXlsxCellValue(value, format, XLSX, { date1904 }) || ''));
    }
    if (kind) return plain('other');
    const unit = format?.includes('%') ? '%' : currencyOf(format);
    const number = Number((value * (unit === '%' ? 100 : 1)).toPrecision(15));
    const places = (String(number).split('.')[1] || '').length;
    return {
      kind: 'number',
      shown:
        unit && unit !== '%'
          ? unit + (places ? number.toFixed(Math.max(2, places)) : number)
          : number + unit,
      value: number,
      places,
      unit,
      unitFirst: unit !== '' && unit !== '%'
    };
  };
  const rows = [];
  for (let row = top; row <= bottom; row++) {
    const cells = [];
    for (let column = left; column <= right; column++) cells.push(read(sheet.cell(row, column)));
    rows.push(cells);
  }
  return { sheet: String(sheet.name()), top, left, rows };
}

const AMOUNT =
  /^(\(|-|\+)?\s*(\p{Sc}|[A-Z]{3}(?=\s))?\s*(-)?\s*(\d[\d.,]*)\s*(%|\p{Sc}|[A-Z]{3})?\s*(\))?$/u;

/**
 * A number as typed in a CSV. `decimal` is the separator it proves the file
 * uses: null when it has none, '?' when "1,234" could mean either.
 * @param {string} text
 */
function parseAmount(text) {
  const match = AMOUNT.exec(text);
  if (!match || (match[1] === '(') !== Boolean(match[6])) return null;
  const digits = match[4];
  // 00123 is a code or an account number, not an amount.
  if (/^0\d/.test(digits) || /[.,]$/.test(digits)) return null;
  const marks = digits.replace(/\d/g, '');
  const last = marks.slice(-1);
  const grouped = (/** @type {string} */ part, /** @type {string} */ mark) =>
    new RegExp(`^\\d{1,3}(\\${mark}\\d{3})+$`).test(part);
  const other = last === '.' ? ',' : '.';
  /** @type {string | null} */
  let decimal = null;
  if (marks && [...marks].some((mark) => mark !== last)) {
    if (!grouped(digits.slice(0, digits.lastIndexOf(last)), other)) return null;
    decimal = last;
  } else if (marks.length > 1) {
    if (!grouped(digits, last)) return null;
    decimal = other;
  } else if (marks) {
    decimal = /^[1-9]\d{0,2}[.,]\d{3}$/.test(digits) ? '?' : last;
  }
  return {
    digits,
    decimal,
    negative: match[1] === '-' || match[1] === '(' || Boolean(match[3]),
    unit: match[2] || match[5] || '',
    unitFirst: Boolean(match[2])
  };
}

/**
 * Each column must agree on its decimal separator before its numbers can be
 * added or compared. Otherwise they stay NaN: quotable, not calculable.
 * @param {string[][]} records
 * @returns {Cell[][]}
 */
function typeCells(records) {
  /** @type {Map<number, Set<string>>} */
  const styles = new Map();
  const typed = records.map((record) =>
    record.map((raw, column) => {
      const text = raw.trim();
      const amount = parseAmount(text);
      if (amount?.decimal) {
        if (!styles.has(column)) styles.set(column, new Set());
        styles.get(column)?.add(amount.decimal);
      }
      return { text, amount };
    })
  );
  return typed.map((record) =>
    record.map(({ text, amount }, column) => {
      if (!text) return plain('blank');
      if (!amount) return plain('text', text);
      const seen = new Set(styles.get(column));
      const unsure = seen.delete('?');
      const [decimal = '.'] = seen;
      const clear = seen.size === 1 || (seen.size === 0 && !unsure);
      const [whole, fraction = ''] = amount.digits.split(decimal);
      const number = Number(whole.replace(/[.,]/g, '') + '.' + (fraction || '0'));
      const usable = clear && Number.isFinite(number) && number <= Number.MAX_SAFE_INTEGER;
      return {
        kind: 'number',
        shown: text,
        value: usable ? number * (amount.negative ? -1 : 1) : NaN,
        places: fraction.length,
        unit: amount.unit,
        unitFirst: amount.unitFirst
      };
    })
  );
}

/**
 * Strict on purpose: an unquoted 1,125.75 or a short row makes the parser
 * throw, and blank lines are kept so a cited row is the row Excel shows.
 * @param {Buffer} raw
 * @param {Budget} budget
 * @returns {Promise<Table[]>}
 */
async function readDelimited(raw, budget) {
  const { decodeTextBuffer, sniffCsvDelimiter } = require('../../analysis/documentExtractors');
  let text = (await decodeTextBuffer(raw)).replace(/^\uFEFF/, '');
  if (/[\uFFFD\0]/.test(text)) return [];
  const declared = /^sep=(.)\r?\n/i.exec(text);
  if (declared) text = text.slice(declared[0].length);
  const { parse } = require('csv-parse/sync');
  /** @type {string[][]} */
  const records = parse(text.replace(/[\r\n]+$/, ''), {
    delimiter: declared ? declared[1] : sniffCsvDelimiter(text),
    to: MAX_ROWS + 2
  });
  if (!fits(records.length, records[0]?.length || 0, budget)) return [];
  return [{ sheet: '', top: declared ? 2 : 1, left: 1, rows: typeCells(records) }];
}

/**
 * The tables of one spreadsheet, or null when the file cannot be read as one.
 * Older Excel and OpenDocument files are not supported. `complete` is false
 * when a sheet with data had to be skipped.
 * @param {Source} source
 * @param {Budget} budget
 * @returns {Promise<Sheets | null>}
 */
async function readTables(source, budget) {
  if (/\.(csv|tsv)$/i.test(source.path || '')) {
    const raw = await readIndexedFile(source, (file) => fs.readFile(file));
    const tables = raw ? await readDelimited(raw, budget) : [];
    return tables.length ? { tables, complete: true } : null;
  }
  if (!/\.xlsx$/i.test(source.path || '')) return null;
  const book = await readIndexedFile(source, async (file) => {
    const { assertZipUncompressedCap } = require('../../analysis/documentExtractors');
    await assertZipUncompressedCap(file, 'XLSX', { maxUncompressedBytes: 16 * 1024 * 1024 });
    return require('xlsx-populate').fromFileAsync(file);
  });
  if (!book || book.sheets().length > MAX_SHEETS) return null;
  /** @type {Table[]} */
  const tables = [];
  let complete = true;
  for (const sheet of book.sheets()) {
    const table = readSheet(book, sheet, budget);
    if (table) tables.push(table);
    else if (sheet.usedRange()) complete = false;
  }
  return { tables, complete };
}

module.exports = { readTables };
