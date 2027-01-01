// @ts-check
/**
 * Answer numerical questions from the cells of retrieved spreadsheets. Code
 * finds the cell, so the figure does not depend on which model is installed.
 */
const path = require('path');
const { readTables } = require('./SpreadsheetTables');
const { fold, itemWords, monthNumber, plainText, tokens, words } = require('./figureTerms');

const MAX_FILES = 8;
const MAX_CELLS = 150000;
const MAX_ANSWERS = 12;

/** @typedef {import('./SpreadsheetTables').Source} Source */
/** @typedef {import('./SpreadsheetTables').Table} Table */
/** @typedef {import('./SpreadsheetTables').Cell} Cell */
/** @typedef {{text: string, citations: string[]}} Answer */
/** @typedef {{documentAnswer: Answer[], modelAnswer: {text: string, notice?: boolean, displayOnly?: boolean}[], followUps: string[], hint?: string}} Result */
/** @typedef {{index: number, name: string, key: string[], numeric: boolean, implied?: boolean}} Column */

/**
 * Includes formats that cannot be opened, such as older Excel: their indexed
 * text has the same column and row problem.
 * @param {{ name?: string, path?: string }} source
 */
function isSpreadsheet(source) {
  return /\.(xlsx|xls|xlsm|ods|csv|tsv)$/i.test(source.path || source.name || '');
}

/** @type {Array<[string, RegExp]>} */
const OPERATIONS = [
  ['maximum', /\b(most|highest|largest|biggest|greatest|top|max(?:imum)?)\b/],
  ['minimum', /\b(fewest|lowest|smallest|least|min(?:imum)?)\b/],
  ['sum', /\b(sum|total|combined|altogether)\b/],
  ['average', /\b(mean|average|avg)\b/]
];

/** @param {string} text */
function operationFor(text) {
  const found = OPERATIONS.filter(([, pattern]) => pattern.test(text));
  if (found.length > 1) return 'ambiguous';
  return found.length ? found[0][0] : 'lookup';
}

const MONEY_NOUN =
  /^(bill|rent|salary|fee|payment|tax|amount|cost|price|balance|income|expense|premium|deposit|spend|pay|owe|total)$/;
const FIGURE_NOUN =
  /\b(value|number of|clicks?|impressions?|revenue|sales|count|amounts?|price|profit|costs?|units|balance|score|quantity)\b/;
// "What is my gas bill?" asks for a figure. "What is the due date of my gas
// bill?" does not.
const NOT_A_FIGURE = [
  /^(write|draft|list|search|open|translate|rewrite|tell me about|any files)\b/,
  /\b(sales|prices?|tax(es)?|expenses?|costs?|count|rent|bills?|payments?|income) (team|reps?|manager|department|list|deck|strategy|agreements?|contracts?|documents?|files?|forms?|categor(y|ies)|polic(y|ies)|methods?|process)\b/,
  // Priority 1 is the top priority: the largest number is the wrong answer.
  /\b(priority|priorities|rank|ranking)\b/
];
const MY_FIGURE =
  /^(whats? |what ((is|was|were) )?|(is|was|were|are) |(?=.* (in|for) ))(my|our)\b(?!.*\b(date|day|number|name|address|terms|status|about)\b)/;

/**
 * Whether a question wants a figure that a spreadsheet may hold.
 * - `strict`: yes. Without a verified cell the model must not see the cells.
 * - `try`: perhaps ("What is the rent?"). The model may read the cells.
 * - `chat`: no. Finding a workbook during a narrative question is common.
 * @param {string} query
 * @param {Source[]} files
 * @returns {'strict' | 'try' | 'chat'}
 */
function questionKind(query, files) {
  const question = words(query).replace(
    /^((please|can you|could you|would you|will you|tell me|show me|give me) )+(?=.*\b(my|our)\b)/,
    ''
  );
  const operation = operationFor(question);
  if (
    /\b(most|least) (relevant|important|recent|useful|interesting|common)\b/.test(question) ||
    /\b(how many|number of|count) (documents?|files?|workbooks?|spreadsheets?)\b/.test(question) ||
    (operation === 'lookup' &&
      /\b(summari[sz]e|summary|describe|explain|overview|trends?)\b/.test(question))
  ) {
    return 'chat';
  }
  if (/\bhow (much|many)\b/.test(question)) return 'strict';
  if (NOT_A_FIGURE.some((pattern) => pattern.test(question))) return 'chat';
  const asked = tokens(query);
  const money = asked.some((t) => MONEY_NOUN.test(t));
  const mine = money && MY_FIGURE.test(question);
  if (
    !mine &&
    (/^(who|whose|where|when|why|how|find|compare|explain|describe|do|does|did|is|are|can|could|should)\b/.test(
      question
    ) ||
      /\b(say|says|said|means|at least|at most)\b/.test(question) ||
      /^what (do|does|did) .*\bmean$/.test(question))
  ) {
    return 'chat';
  }
  const subjects = new Set([
    ...itemWords(asked),
    ...asked.filter((t) => MONEY_NOUN.test(t) || /^m\d+$/.test(t))
  ]);
  const shares = files.some(
    (file) =>
      !file.extractedText ||
      // "What did I spend in total?" could be about any of them.
      !itemWords(asked).length ||
      tokens(file.name + ' ' + file.extractedText).some((t) => subjects.has(t))
  );
  if (!shares) return 'chat';
  if (operation !== 'lookup' || mine) return 'strict';
  // "Which documents are related to sales?" only mentions a figure.
  const asksForIt =
    /^what(s| is| are| was| were)\b/.test(question) ||
    !/\b(sales|price|count|value|documents?|files?)\b/.test(question);
  if (FIGURE_NOUN.test(question) && asksForIt) return 'strict';
  return /^whats?\b/.test(question) && money ? 'try' : 'chat';
}

/** @param {number} n */
function columnLetter(n) {
  let letters = '';
  for (; n > 0; n = Math.floor((n - 1) / 26))
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  return letters;
}

/**
 * Remove one contiguous phrase, or null when it is not there.
 * @param {string[]} list
 * @param {string[]} phrase
 */
function take(list, phrase) {
  if (!phrase.length) return null;
  const at = list.findIndex((_, i) => phrase.every((word, j) => list[i + j] === word));
  return at < 0 ? null : [...list.slice(0, at), ...list.slice(at + phrase.length)];
}

const SLASHED_DATE = /^(\d{1,2})[/.](\d{1,2})[/.]((?:19|20)\d\d)$/;

/**
 * Which part of the slashed dates in a column is the month, or 0 when no
 * date in it has a part above 12 to tell.
 * @param {string[]} texts
 */
function monthPartOf(texts) {
  const dates = texts.map((text) => SLASHED_DATE.exec(text.trim())).filter((d) => d !== null);
  const second = dates.some((d) => Number(d[2]) > 12);
  const first = dates.some((d) => Number(d[1]) > 12);
  return first === second ? 0 : second ? 1 : 2;
}

/**
 * The month a row stands for: October, Oct 2026, Oct-26, 2026-10, 2026-10-01,
 * Oct 14, 2026. 10/14/2026 counts when the column shows which part is the day.
 * @param {string} text
 * @param {number} [monthPart] - 1 or 2: the part of a slashed date with the month
 */
function monthLabel(text, monthPart = 0) {
  const value = text.trim().toLowerCase();
  const named = /^([a-z]{3,9})\.?(?:[\s\-/,']+(\d{4}|\d{2}))?$/.exec(value);
  if (named && monthNumber(named[1])) {
    const year = named[2]?.length === 2 ? '20' + named[2] : named[2] || '';
    return { month: monthNumber(named[1]), year, day: false };
  }
  const full =
    /^([a-z]{3,9})\.? \d{1,2},? ((?:19|20)\d\d)$/.exec(value) ||
    /^\d{1,2} ([a-z]{3,9})\.?,? ((?:19|20)\d\d)$/.exec(value);
  if (full && monthNumber(full[1])) {
    return { month: monthNumber(full[1]), year: full[2], day: true };
  }
  const slashed = SLASHED_DATE.exec(value);
  if (slashed && monthPart) {
    return { month: Number(slashed[monthPart]), year: slashed[3], day: true };
  }
  const iso = /^((?:19|20)\d\d)-(0[1-9]|1[0-2])(-\d\d)?$/.exec(value);
  return iso ? { month: Number(iso[2]), year: iso[1], day: Boolean(iso[3]) } : null;
}

// Every word of the question must be accounted for. Silently dropping a date,
// a country or "last" would turn a scoped question into a different figure.
const NEUTRAL = new Set(
  (
    'a all an across and are as at calculate can did do does find for from get gets give got ' +
    'had has have how i in is it many me much my of on our please s search sheet sheets ' +
    'show spreadsheet spreadsheets the these to value values was we were what whats which with ' +
    'workbook workbooks you your exports export console number tell csv excel'
  )
    .split(' ')
    .map(fold)
);
const SPECIFIC = new Set(['received', 'earned', 'sold', 'pay', 'spend'].map(fold));
const PAYMENT = new Set(['pay', 'spend', 'cost', 'amount']);
const MONEY_STATUS =
  /^(pay|spend|cost|amount|budget|plan|planned|estimate|estimated|forecast|target|actual|due|owed)$/;
// Numbers that name something, or that are a level at a moment in time, mean
// nothing when added up.
const IDENTIFIER =
  /(#|\b(no|nos|number|id|code)\.?)\s*$|^(order|invoice|receipt|transaction|account|check|cheque|year)s?$/i;
const LEVEL =
  /\b(balance|price|rate|score|position|rank|average|avg|percent|percentage|age|year)\b/;
const TOTAL_ROW = /\b(grand|sub)?-?totals?\b|^(sum|overall)\b/i;
const PAYMENT_STATE = /^(paid|unpaid|due|overdue|pending|open|closed)$/i;

const TIME_WORDS = new Set(['month', 'year', 'week', 'day', 'per', 'each', 'every', 'date']);

/** @param {Cell | undefined | null} cell */
const isTotal = (cell) =>
  cell?.kind === 'text' && /^(grand )?(sub)?totals?$/i.test(cell.shown.trim());

/** @param {Column} column @param {string} word */
function namesGroup(column, word) {
  const key = column.key[0] === 'top' ? column.key.slice(1) : column.key;
  return key.length === 1 && key[0] === word;
}

/**
 * Only complete tables with unambiguous headings qualify.
 * @param {Table} table
 * @returns {Column[] | null}
 */
function readColumns(table) {
  const [head, ...data] = table.rows;
  /** @type {Column[]} */
  const columns = [];
  for (const [index, cell] of head.entries()) {
    if (cell.kind !== 'text' || cell.shown.length > 160) return null;
    const key = tokens(cell.shown);
    if (!key.length || columns.some((c) => c.key.join(' ') === key.join(' '))) return null;
    const first = data.map((row) => row[index]).find((c) => c.kind !== 'blank');
    columns.push({ index, name: plainText(cell.shown), key, numeric: first?.kind === 'number' });
  }
  return columns;
}

/**
 * @param {Table} table
 * @param {Source} source
 * @param {string} query
 * @returns {{ answers: Answer[], hint?: string, skipped?: boolean }} `skipped`: the table has
 *   the column asked for, but it cannot be totalled or ranked safely.
 */
function answerFromTable(table, source, query) {
  /** @type {{ answers: Answer[], hint?: string }} */
  const none = { answers: [] };
  const columns = readColumns(table);
  if (!columns) return none;
  const data = table.rows.slice(1);
  const said = words(query);
  const operation = operationFor(said);
  const asked = tokens(query.replace(/\bthis (?=(spread)?sheet|workbook|file|export)/gi, ''));
  const file = plainText(path.basename(source.path));
  const fileWords = words(file).split(' ');
  const texts = columns.filter((c) => !c.numeric);
  const numbers = columns.filter((c) => c.numeric);
  const twoColumns = numbers.length === 1 && texts.length === 1;

  /** @type {Column | undefined} */
  let metric;
  const named = numbers.filter((c) => take(asked, c.key));
  if (named.length > 1) {
    // "Electric bill paid" also contains "Electric bill".
    const widest = named.filter((c) => named.every((other) => take(c.key, other.key)));
    if (widest.length !== 1) return none;
    metric = widest[0];
  } else if (named.length) {
    metric = named[0];
  } else if (operation === 'lookup' && twoColumns) {
    const own = numbers[0].key.filter((w) => !TIME_WORDS.has(w) && !NEUTRAL.has(w));
    if (own.some((w) => asked.includes(w))) metric = { ...numbers[0], implied: true };
    else {
      // A row the question names under a heading it does not: say where it
      // is, never the figure. "Rent" may be the plan rather than the rent.
      const row = data.filter((r) => {
        const rest = take(asked, tokens(r[texts[0].index].shown));
        return rest?.every((w) => NEUTRAL.has(w));
      });
      if (row.length !== 1) return none;
      const label = plainText(row[0][texts[0].index].shown);
      return {
        answers: [],
        hint: `${file} lists ${label} under "${numbers[0].name}". Ask for that heading if it is what you want.`
      };
    }
  }
  if (!metric) return none;
  const chosen = metric;

  const rest = chosen.implied ? asked : take(asked, chosen.key) || asked;
  const groups = columns.filter(
    (c) => c.index !== chosen.index && rest.some((word) => namesGroup(c, word))
  );
  if (groups.length > 1) return none;
  if (!groups.length && texts.length > 1 && operation === 'lookup') return none;
  const group = groups[0] || texts[0] || columns.find((c) => c.index !== chosen.index);
  if (!group && operation === 'lookup') return none;

  const statusHeading =
    columns.some((c) => c.key.some((w) => MONEY_STATUS.test(w))) ||
    data.some((row) => row.some((c) => c.kind === 'text' && PAYMENT_STATE.test(c.shown.trim())));
  // "Units sold" fits "how many units were sold" better than "Units" does.
  if (
    columns.some(
      (c) => c.index !== chosen.index && c.key.some((w) => SPECIFIC.has(w) && rest.includes(w))
    )
  ) {
    return none;
  }
  // The file name can say which year it covers only if the rows do not.
  const fileYears = new Set(fileWords.filter((w) => /^(19|20)\d\d$/.test(w)));
  const rowsHaveYears = table.rows.some(
    (row) =>
      row.some(
        (c) => c.kind !== 'blank' && /(^|\D)(19|20)\d\d(\D|$)/.test(c.shown) && c.kind === 'text'
      ) || row.some((c, i) => c.kind === 'number' && columns[i].key.includes('year'))
  );
  // Units in stock are not units sold, and an invoice is not money received.
  const movement = /\b(sold|sales?|received|earned|clicks?|impressions?|views?|visits?)\b/;
  const context = statusHeading ? '' : words([chosen.name, table.sheet, file].join(' '));
  const saidWords = said.split(' ');
  /** @param {string} word */
  const accounted = (word) =>
    NEUTRAL.has(word) ||
    operationFor(word) !== 'lookup' ||
    (PAYMENT.has(word) && !statusHeading) ||
    (/^(sold|received|earned)$/.test(word) && movement.test(context)) ||
    (fileYears.size === 1 && fileYears.has(word) && !rowsHaveYears) ||
    Boolean(
      chosen.implied &&
      (chosen.key.includes(word) || (word === 'per' && chosen.key.includes('month')))
    ) ||
    // "Total clicks per query" is not "total clicks across queries".
    Boolean(
      group &&
      namesGroup(group, word) &&
      (!/sum|average/.test(operation) || saidWords.some((w) => w !== word && fold(w) === word))
    );

  /** @type {{ answers: Answer[], skipped?: boolean }} */
  const declined = { answers: [], skipped: operation !== 'lookup' };
  if (operation !== 'lookup') {
    if (!rest.every(accounted)) return none;
    if (IDENTIFIER.test(table.rows[0][chosen.index].shown.trim())) return none;
    if (operation === 'sum' && LEVEL.test(words(chosen.name))) return none;
    const quantity = numbers.some((c) => /\b(qty|quantity|units?|hours)\b/.test(words(c.name)));
    if (
      /^(sum|average)$/.test(operation) &&
      quantity &&
      /^(unit )?(cost|value)s?$/.test(words(chosen.name))
    ) {
      return none;
    }
  }

  const labels = data.map((row) => (group ? row[group.index] : null));
  if (labels.some((label) => label && !['text', 'number', 'blank'].includes(label.kind))) {
    return declined;
  }
  if (labels.some((label) => label && label.shown.length > 160)) return declined;
  // A value without a label is a continuation or a missing record.
  if (data.some((row, i) => labels[i]?.kind === 'blank' && row.some((c) => c.kind !== 'blank'))) {
    return declined;
  }

  const column = columnLetter(table.left + chosen.index);
  const place = file + ', ' + (table.sheet ? plainText(table.sheet) + '!' : '') + column;
  /** @param {number} i */
  const rowNumber = (i) => table.top + 1 + i;
  /** @param {string} title @param {string} figure @param {string} cells @returns {Answer} */
  const cite = (title, figure, cells) => ({
    text: `${title} — ${figure} (${place}${cells}) [${source.id}]`,
    citations: [source.id]
  });
  /** @param {number} i @param {Cell} cell */
  const citeRow = (i, cell) =>
    cite(
      group ? plainText(labels[i]?.shown) : 'Row ' + rowNumber(i),
      plainText(cell.shown) + ' ' + chosen.name.toLowerCase(),
      String(rowNumber(i))
    );

  if (operation === 'lookup') {
    const lastLabel = labels.reduce((at, label, i) => (label?.kind === 'blank' ? at : i), -1);
    if (labels.some((label, i) => isTotal(label) && i !== lastLabel)) return none;
    const monthPart = monthPartOf(labels.map((label) => label?.shown || ''));
    const months = labels
      .filter((label) => label && label.kind !== 'blank' && !isTotal(label))
      .map((label) => monthLabel(label?.shown || '', monthPart));
    const monthly = months.length > 0 && months.every(Boolean);
    if (monthly) {
      const keys = new Set(months.map((m) => m?.year + '-' + m?.month));
      if (keys.size !== months.length) return none;
      if (months.some((m) => m?.day) && texts.length > 1) return none;
    } else if (
      data.some((row, i) => row[chosen.index].kind === 'blank' && labels[i]?.kind !== 'blank')
    ) {
      return none;
    }
    const askedMonths = rest.filter((w) => /^m\d+$/.test(w));
    const hits = [];
    for (const [i, label] of labels.entries()) {
      if (!label || label.kind === 'blank' || isTotal(label)) continue;
      const month = monthly ? monthLabel(label.shown, monthPart) : null;
      let left;
      if (month) {
        const same = askedMonths.length === 1 && askedMonths[0] === 'm' + month.month;
        left = same ? take(rest, askedMonths) : null;
        if (left && month.year) left = take(left, [month.year]) || left;
      } else {
        left = take(rest, tokens(label.shown));
      }
      if (left?.every(accounted)) hits.push(i);
    }
    const cell = hits.length === 1 ? data[hits[0]][chosen.index] : null;
    return cell?.kind === 'number' ? { answers: [citeRow(hits[0], cell)] } : none;
  }

  // "Which region had the most sales?" needs a sum per region first.
  const titles = labels.filter((l) => l && l.kind !== 'blank').map((l) => words(l?.shown));
  if (groups.length && new Set(titles).size !== titles.length) return declined;
  // Q1 repeats January to March.
  if (titles.some((t) => /^(q[1-4]|h[12]|ytd)\b/.test(t)) && titles.some((t) => monthLabel(t))) {
    return declined;
  }
  const mixedCurrency = columns.some((c) => {
    const codes = new Set(data.map((row) => row[c.index].shown.trim()).filter(Boolean));
    return codes.size > 1 && [...codes].every((code) => /^[A-Z]{3}$/.test(code));
  });
  if (mixedCurrency) return declined;
  /** @type {Array<{ i: number, cell: Cell }>} */
  const rows = [];
  for (const [i, row] of data.entries()) {
    if (row.every((c) => c.kind === 'blank')) continue;
    const cell = row[chosen.index];
    if (cell.kind !== 'number' || !Number.isFinite(cell.value)) return declined;
    if (row.some((c) => c.kind === 'text' && TOTAL_ROW.test(c.shown.trim()))) return declined;
    rows.push({ i, cell });
  }
  if (!rows.length || new Set(rows.map((r) => r.cell.unit)).size > 1) return declined;

  if (operation === 'sum' || operation === 'average') {
    const { unit, unitFirst } = rows[0].cell;
    const total = rows.reduce((sum, r) => sum + r.cell.value, 0);
    if (Math.abs(total) > Number.MAX_SAFE_INTEGER || (unit === '%' && operation === 'sum')) {
      return none;
    }
    const places = Math.min(15, Math.max(...rows.map((r) => r.cell.places)));
    const amount =
      operation === 'sum'
        ? total.toFixed(places)
        : String(Number((total / rows.length).toFixed(Math.max(2, places))));
    return {
      answers: [
        cite(
          operation === 'sum' ? 'Total' : 'Average',
          `${unitFirst ? unit : ''}${amount}${unitFirst ? '' : unit} ${chosen.name.toLowerCase()}, ` +
            `${rows.length} ${rows.length === 1 ? 'row' : 'rows'}`,
          rowNumber(rows[0].i) + ':' + column + rowNumber(rows[rows.length - 1].i)
        )
      ]
    };
  }
  // The largest expense in a list of outflows is the most negative number.
  if (rows.some((r) => r.cell.value < 0)) return declined;
  const compare = operation === 'maximum' ? Math.max : Math.min;
  const best = rows.reduce((value, r) => compare(value, r.cell.value), rows[0].cell.value);
  return { answers: rows.filter((r) => r.cell.value === best).map((r) => citeRow(r.i, r.cell)) };
}

/**
 * null leaves regular chat alone. Once a figure is requested, inability to
 * establish the cell must never lead to model guesses. An empty
 * `documentAnswer` says so; the caller may still answer from the other files,
 * without the spreadsheets.
 * @param {string} query
 * @param {Source[]} sources
 * @param {AbortSignal} [signal]
 * @returns {Promise<Result | null>}
 */
async function answerSpreadsheetQuestion(query, sources, signal) {
  const files = sources.filter(isSpreadsheet);
  if (!files.length) return null;
  const kind = questionKind(query, files);
  if (kind === 'chat') return null;

  /** @type {Answer[]} */
  const answers = [];
  /** @type {Set<string>} */
  const hints = new Set();
  let incomplete = false;
  let skipped = false;
  let textOnly = false;
  /** @returns {Result | null} */
  const unavailable = () => {
    const namesMonth = tokens(query).some((t) => /^m\d+$/.test(t));
    if (kind === 'try' && !namesMonth) return null;
    // "What are the top risks?" about a list without a single number.
    if (textOnly && !/\bhow (much|many)\b/.test(words(query))) return null;
    const hint = hints.size === 1 ? [...hints][0] : '';
    return {
      documentAnswer: [],
      modelAnswer: [
        {
          text:
            'I could not verify that figure in a spreadsheet cell. Name the column heading and ' +
            'the row, for example "electric bill in October". I can read .xlsx, .csv and .tsv files.'
        },
        ...(hint ? [{ text: hint, notice: true, displayOnly: true }] : [])
      ],
      followUps: [],
      ...(hint ? { hint } : {})
    };
  };

  if (files.length > MAX_FILES || operationFor(words(query)) === 'ambiguous') return unavailable();
  const budget = { remaining: MAX_CELLS };
  let numbers = false;
  for (const file of files) {
    signal?.throwIfAborted();
    try {
      const read = await readTables(file, budget);
      if (!read?.complete) incomplete = true;
      for (const table of read?.tables || []) {
        numbers ||= table.rows
          .slice(1)
          .some((row) => row.some((c) => c.kind !== 'text' && c.kind !== 'blank'));
        const found = answerFromTable(table, file, query);
        skipped ||= Boolean(found.skipped);
        answers.push(...found.answers);
        if (found.hint) hints.add(found.hint);
      }
    } catch {
      incomplete = true;
    }
    if (answers.length > MAX_ANSWERS || budget.remaining < 0) return unavailable();
  }
  signal?.throwIfAborted();
  textOnly = !incomplete && !numbers;
  // The highest of what could be read is not the highest.
  const ranking = /imum$/.test(operationFor(words(query)));
  if (!answers.length || (ranking && skipped)) return unavailable();
  return {
    documentAnswer: answers,
    modelAnswer:
      incomplete || skipped
        ? [
            {
              text: 'Only verified sheets are shown. Some retrieved workbooks could not be checked.',
              notice: true
            }
          ]
        : [],
    followUps: []
  };
}

module.exports = { answerSpreadsheetQuestion, isSpreadsheet };
