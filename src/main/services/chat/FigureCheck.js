// @ts-check
/**
 * Check the amounts in a model's answer against the files it read, and quote
 * a second file beside a figure taken from a spreadsheet cell.
 *
 * Small local models copy a real amount for the wrong month, or invent one. A
 * prompt lowers how often that happens; only code can rule it out. It cannot
 * tell whether the model picked the right line of the right bill.
 */
const { itemWords, monthName, monthNumber, plainText, tokens, words } = require('./figureTerms');

const MONTH =
  'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const DUE = /\b(due|pay(?:able|ment)? (?:by|on)|draft(?:ed)?|autopay|deadline|expires?|late)\b/i;
const RECURRING = /\b(monthly|per month|each month|every month|a month)\b|\/ ?mo(nth)?\b/i;
const AMOUNT = /(?:\p{Sc}\s*)?\d(?:[\d.,]*\d)?(?:\s*\p{Sc})?/gu;
// Lines that say what a document covers, as opposed to a month in passing.
const HEADING = /\b(statement|bill|billing|invoice|period|service|payslip|receipt)\b/i;
const FULL_DATE = `(?:(?:${MONTH})\\.?\\s+\\d{1,2}(?:,?\\s+\\d{4})?|\\d{1,2}[/.]\\d{1,2}[/.]\\d{4}|\\d{4}-\\d\\d-\\d\\d)`;
const DATE_RANGE = new RegExp(`${FULL_DATE}\\s*(?:to|through|until|-|–|—)\\s*${FULL_DATE}`, 'gi');
const CURRENCY_WORD = 'dollars?|bucks|euros?|pounds?|usd|eur|gbp|cad|aud|chf';
const NUMBER_WORDS =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
    ' '
  );
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const SPELLED_MONEY = new RegExp(
  `\\b(${[...NUMBER_WORDS, ...TENS, 'hundred', 'thousand'].join('|')})\\s+(${CURRENCY_WORD})\\b`,
  'i'
);
// 804 kWh and 1250 Main St are numbers in the file, but not amounts.
const MEASURED =
  /^\s*(kwh|kw|mwh|therms?|ccf|gal(lons?)?|units?|miles?|km|hours?|hrs?|days?|bed(room)?s?|(\p{Lu}\p{L}+\s+){1,3}(st|street|ave|avenue|rd|road|dr|drive|ln|lane|blvd|way|ct|court)\b)/iu;
const LINES = /\n+|(?<=[.!?])\s+(?=\p{Lu})/u;

/** @typedef {{text: string, citations?: string[], notice?: boolean}} Item */
/** @typedef {{text: string, citations: string[]}} Quote */
/** @typedef {{documentAnswer: Item[], modelAnswer: Item[], followUps?: string[]}} Reply */
/** @typedef {{month: number, year: string, role: 'period'|'date'|'due'}} MonthMention */

/**
 * Text taken from the file itself. `summary` and `snippet` may be written by
 * a model, so they are not evidence of an amount.
 * @param {any} source
 */
function evidence(source) {
  return [
    source.extractedText,
    source.matchDetails?.contextSnippet,
    source.matchDetails?.bestSnippet
  ]
    .filter((part) => typeof part === 'string' && part)
    .join('\n');
}

/**
 * Months in a text. A full date is a day on which something happens, often
 * when a bill is due, and says little about the month the bill covers.
 * @param {string} text
 * @returns {MonthMention[]}
 */
function monthsIn(text) {
  /** @type {MonthMention[]} */
  const found = [];
  /** @param {number} index */
  const before = (index) => text.slice(Math.max(0, index - 40), index);
  // "November 1 to November 30" is the period itself, not two dates.
  const ranges = [...text.matchAll(DATE_RANGE)].map((m) => [m.index, m.index + m[0].length]);
  /** @param {number} index */
  const inRange = (index) => ranges.some(([from, to]) => index >= from && index < to);
  const named = new RegExp(
    `\\b(${MONTH})\\b\\.?(?:\\s+(\\d{1,2})(?!\\d|[.,]\\d))?(?:,?\\s+((?:19|20)\\d\\d)(?!\\d|[.,]\\d))?`,
    'gi'
  );
  for (const match of text.matchAll(named)) {
    // Without a day or a year, "may" and "march" are ordinary words, and
    // "April Jones" is a person.
    const alone = !match[2] && !match[3];
    if (alone && /^(may|mar|march)$/i.test(match[1])) {
      const capital = /^\p{Lu}\p{Ll}/u.test(match[1]);
      if (!capital && !/\b(in|for|of|during)\s+$/i.test(before(match.index))) continue;
    }
    const lead = before(match.index);
    const day = match[2] || /\b\d{1,2}(st|nd|rd|th)?\s+$/.test(lead);
    found.push({
      month: monthNumber(match[1].toLowerCase()),
      year: match[3] || '',
      role: !day || inRange(match.index) ? 'period' : DUE.test(lead) ? 'due' : 'date'
    });
  }
  /** @param {RegExpExecArray | RegExpMatchArray} match @param {string[]} months @param {string} year */
  const addDate = (match, months, year) => {
    const index = match.index || 0;
    const role = inRange(index) ? 'period' : DUE.test(before(index)) ? 'due' : 'date';
    for (const month of months.map(Number)) {
      if (month >= 1 && month <= 12) found.push({ month, year, role });
    }
  };
  for (const m of text.matchAll(/\b((?:19|20)\d\d)-(\d\d)-\d\d\b/g)) addDate(m, [m[2]], m[1]);
  for (const m of text.matchAll(/(?<![\d/.])(0?[1-9]|1[0-2])\/((?:19|20)\d\d)\b/g)) {
    found.push({ month: Number(m[1]), year: m[2], role: 'period' });
  }
  // 04/05/2026 is April or May depending on the country. Another date in the
  // same text, such as 11/30/2026, settles it; otherwise count both.
  const slashed = [...text.matchAll(/\b(\d{1,2})[/.](\d{1,2})[/.]((?:19|20)\d\d)\b/g)];
  const monthFirst = slashed.some((m) => Number(m[2]) > 12);
  const dayFirst = slashed.some((m) => Number(m[1]) > 12);
  for (const m of slashed) {
    addDate(m, monthFirst === dayFirst ? [m[1], m[2]] : [monthFirst ? m[1] : m[2]], m[3]);
  }
  return found;
}

/** 142,18 and $142.18 are the same amount; $1.5k is 1500. @param {string} amount */
function canonical(amount) {
  const digits = amount.replace(/[^\d.,]/g, '');
  const small = /^0[.,](\d{3,})$/.exec(digits);
  if (small) return '0.' + small[1];
  const fraction = /[.,](\d{1,2})$/.exec(digits);
  const whole = (fraction ? digits.slice(0, fraction.index) : digits).replace(/[.,]/g, '');
  const value = Number(whole + '.' + (fraction?.[1] || '0'));
  return (value * (/k$/i.test(amount.trim()) ? 1000 : 1)).toFixed(2);
}

/** @param {string} amount */
const isMoney = (amount) => /\p{Sc}|[.,]\d{2}$/u.test(amount);

/** "sixty-two days" as "62 days". @param {string} text */
function digitsForWords(text) {
  const tens = new RegExp(
    `\\b(${TENS.join('|')})(?:[- ](${NUMBER_WORDS.slice(1, 10).join('|')}))?\\b`,
    'gi'
  );
  return text
    .replace(tens, (_, ten, one) =>
      String(
        (TENS.indexOf(ten.toLowerCase()) + 2) * 10 +
          (one ? NUMBER_WORDS.indexOf(one.toLowerCase()) : 0)
      )
    )
    .replace(new RegExp(`\\b(${NUMBER_WORDS.join('|')})\\b`, 'gi'), (word) =>
      String(NUMBER_WORDS.indexOf(word.toLowerCase()))
    );
}

/** @typedef {{ text: string, index: number, end: number }} Amount */

/**
 * Amounts in a text, leaving out citations, percentages, dates and file
 * names. Whole numbers count from 100 up, or from 2 up when `counts` is set.
 * Removed parts are blanked, not cut, so positions stay true.
 * @param {string} text
 * @param {{ names?: string[], counts?: boolean }} [options]
 * @returns {Amount[]}
 */
function findAmounts(text, { names = [], counts = false } = {}) {
  /** @param {string} part */
  const blank = (part) => ' '.repeat(part.length);
  let rest = text.replace(/\[doc-\d+\]/g, blank).replace(/\d[\d.,]*\s*%/g, blank);
  for (const name of names) if (name) rest = rest.split(name).join(blank(name));
  rest = rest
    .replace(
      new RegExp(
        `\\b(${MONTH})\\.?\\s+\\d{1,2}(?!\\d|[.,]\\d)(,?\\s+(?:19|20)\\d\\d(?!\\d|[.,]\\d))?`,
        'gi'
      ),
      blank
    )
    .replace(/\b\d{4}-\d\d-\d\d\b|\b\d{1,2}[/.]\d{1,2}[/.]\d{4}\b|\b\d{1,2}\/\d{4}\b/g, blank);
  /** @type {Amount[]} */
  const found = [];
  for (const match of rest.matchAll(AMOUNT)) {
    const index = match.index;
    let end = index + match[0].length;
    let amount = match[0];
    const after = rest.slice(end, end + 12);
    const thousands = /^k\b/i.exec(after);
    if (thousands) {
      amount += 'k';
      end += 1;
    }
    // "95 dollars" and "USD 95" are as much money as $95.
    if (
      new RegExp(`^k?\\s*(${CURRENCY_WORD})\\b`, 'i').test(after) ||
      new RegExp(`\\b(${CURRENCY_WORD})\\s*$`, 'i').test(rest.slice(Math.max(0, index - 6), index))
    ) {
      amount = '$' + amount;
    }
    const value = Number(canonical(amount));
    if (
      isMoney(amount) ||
      /\p{Sc}/u.test(amount) ||
      (value >= (counts ? 2 : 100) && !/^(19|20)\d\d$/.test(amount))
    ) {
      found.push({ text: amount, index, end });
    }
  }
  return found;
}

/** @param {string} text @param {{ names?: string[], counts?: boolean }} [options] */
const amountsIn = (text, options) => findAmounts(text, options).map((a) => a.text);

/** @param {string} query */
function readQuestion(query) {
  const list = tokens(query);
  const numeric = /(?<![\d/])(0?[1-9]|1[0-2])\/((?:19|20)\d\d)\b/.exec(query);
  const months = [
    ...new Set([
      ...list.filter((t) => /^m\d+$/.test(t)).map((t) => Number(t.slice(1))),
      ...(numeric ? [Number(numeric[1])] : [])
    ])
  ];
  const said = words(query);
  /** @type {RegExp | null} */
  let summary = null;
  let superlative = false;
  if (/\b(total|sum|combined|altogether)\b/.test(said)) {
    // "The invoice total" is one amount. "The total of my bills" is not.
    if (/\b(bills|expenses|costs|payments|invoices|all)\b/.test(said)) {
      summary = /\b(total|sum|combined)\b/i;
    }
  } else if (/\b(average|avg|mean)\b/.test(said)) summary = /\b(average|mean)\b/i;
  else if (/\b(highest|largest|biggest|max|maximum|most)\b/.test(said)) {
    summary = /\b(highest|largest|maximum|most|top)\b/i;
    superlative = true;
  } else if (/\b(lowest|smallest|min|minimum|least|fewest)\b/.test(said)) {
    summary = /\b(lowest|smallest|minimum|least)\b/i;
    superlative = true;
  }
  return {
    month: months.length === 1 ? months[0] : 0,
    months,
    relative: /\b(last|this|previous|current|next) (month|year|quarter)\b/.exec(said)?.[0] || '',
    year: list.find((t) => /^(19|20)\d\d$/.test(t)) || '',
    items: itemWords(list),
    nouns: list.filter((t) => /^(bill|fee|balance|payment|charge|total|price)$/.test(t)),
    counts: /\bhow many\b/.test(said),
    summary,
    superlative
  };
}
/** @typedef {ReturnType<typeof readQuestion>} Question */

/** @param {string} text @param {string} item */
const names = (text, item) =>
  tokens(text).some((word) => word === item || (item.length >= 5 && word.startsWith(item)));

/** @param {MonthMention} mention @param {Question} asked */
const isAskedMonth = (mention, asked) =>
  (!asked.month || mention.month === asked.month) &&
  (!asked.year || !mention.year || mention.year === asked.year);

/**
 * Whether some of a file's months are the one asked for.
 * @param {MonthMention[]} mentions
 * @param {Question} asked
 */
function compareMonths(mentions, asked) {
  const same = mentions.filter((m) => isAskedMonth(m, asked)).length;
  return same === mentions.length ? 'ok' : same ? 'unclear' : 'other';
}

/**
 * Whether a file is about the month and year asked for. A heading such as
 * "Statement for November 2026" decides; a month in passing does not.
 * @param {any} source
 * @param {Question} asked
 * @returns {'ok' | 'other' | 'unclear'}
 */
function periodOf(source, asked) {
  if (!asked.month && !asked.year) return asked.relative ? 'unclear' : 'ok';
  const text = evidence(source);
  const all = monthsIn(text);
  /** @type {string[]} */
  const years = text.match(/(?<![\d.,$])(19|20)\d\d(?![\d]|[.,]\d)/g) || [];
  if (asked.year && !asked.month) {
    // A 2025 tax return is signed in 2026: the year named first is its own.
    if (years[0] === asked.year) return 'ok';
    if (years.includes(asked.year)) return 'unclear';
  }
  if (asked.year && years.length && !years.includes(asked.year)) {
    return RECURRING.test(text) ? 'unclear' : 'other';
  }
  const headings = text
    .split(LINES)
    .filter((/** @type {string} */ line) => HEADING.test(line) && !amountsIn(line).some(isMoney))
    .flatMap(monthsIn)
    .filter((/** @type {MonthMention} */ m) => m.role === 'period');
  if (headings.length) {
    const verdict = compareMonths(headings, asked);
    return verdict === 'other' && RECURRING.test(text) ? 'unclear' : verdict;
  }
  const periods = all.filter((m) => m.role === 'period');
  const verdict = periods.length ? compareMonths(periods, asked) : 'unclear';
  if (verdict !== 'other') return verdict;
  const dated = all.some((m) => m.role === 'date' && isAskedMonth(m, asked));
  return RECURRING.test(text) || dated ? 'unclear' : 'other';
}

/**
 * The same for one amount: a line that names a month beats the heading.
 * @param {string[]} lines - The lines that hold the amount
 * @param {'ok' | 'other' | 'unclear'} file - From `periodOf`
 * @param {Question} asked
 */
function periodOfAmount(lines, file, asked) {
  if (!asked.month) return file;
  const verdicts = lines.map((line) => {
    const months = monthsIn(line).filter((m) => m.role === 'period');
    // "Your November bill" does not say which year: the file does.
    const noYear = asked.year && !months.some((m) => m.year);
    return !months.length || (noYear && file === 'other') ? file : compareMonths(months, asked);
  });
  return verdicts.find((v) => v === 'ok') || verdicts.find((v) => v === 'unclear') || 'other';
}

/**
 * The file's own words about the figure asked for, or ''.
 * @param {any} source
 * @param {Question} asked
 */
function quoteFrom(source, asked) {
  if (asked.summary || asked.relative || asked.months.length > 1 || !asked.items.length) return '';
  const period = periodOf(source, asked);
  // A line without a year cannot vouch for a file from another year.
  if (asked.year && period === 'other') return '';
  const text = source.extractedText || evidence(source);
  const needed = [...asked.items, ...asked.nouns];
  /** @param {string} line */
  const relevant = (line) =>
    asked.month
      ? asked.items.some((item) => names(line, item))
      : needed.every((word) => names(line, word));
  /** @param {string} line */
  const inMonth = (line) =>
    !asked.month || monthsIn(line).some((m) => m.role === 'period' && isAskedMonth(m, asked));
  /** @param {string} line */
  const hasMoney = (line) => amountsIn(line).some(isMoney);
  if (!relevant(text)) return '';
  const lines = text
    .split(LINES)
    .map((/** @type {string} */ line) => line.trim())
    .filter(Boolean);
  const best = lines.filter(
    (/** @type {string} */ line) => hasMoney(line) && inMonth(line) && relevant(line)
  );
  if (best.length && (period !== 'other' || asked.month))
    return plainText(best.slice(0, 2).join(' … '), 400);
  if (period !== 'ok') return '';
  const start = asked.month ? lines.findIndex(inMonth) : -1;
  if (start < 0) return '';
  const passage = plainText(lines.slice(start).join(' · '), 400);
  return hasMoney(passage) ? passage : '';
}

/** @param {any} source @param {Question} asked @returns {Quote | null} */
function quoteItem(source, asked) {
  const quote = quoteFrom(source, asked);
  if (!quote) return null;
  const single = amountsIn(quote).filter(isMoney).length === 1;
  return {
    text:
      plainText(source.name) +
      (single ? ' says: ' : ' has these figures. Check which one you need: ') +
      `"${quote}" [${source.id}]`,
    citations: [source.id]
  };
}

/**
 * What other files say beside a figure read from a cell. A budget and a bill
 * can both be right, so neither is preferred.
 * @param {string} query
 * @param {Item[]} cells
 * @param {any[]} sources - The files that are not spreadsheets
 * @returns {{ quotes: Quote[], notices: string[] }}
 */
function otherFilesNote(query, cells, sources) {
  const asked = readQuestion(query);
  if (!asked.items.length) return { quotes: [], notices: [] };
  if (asked.summary || /\b(total|sum|combined)\b/.test(words(query))) {
    const related = sources.filter((s) => asked.items.every((item) => names(evidence(s), item)));
    return {
      quotes: [],
      notices: related
        .slice(0, 3)
        .map((s) => `${plainText(s.name)} also mentions this. It is not part of this figure.`)
    };
  }
  /** @type {Quote[]} */
  const quotes = [];
  for (const source of sources) {
    const item = quotes.length < 3 ? quoteItem(source, asked) : null;
    if (item) quotes.push(item);
  }
  const notices = [];
  if (quotes.length === 1 && cells.length === 1) {
    const [quoted, ...more] = amountsIn(quotes[0].text, {
      names: sources.map((s) => plainText(s.name))
    }).filter(isMoney);
    const cell = /— [^\d(]*(\d[\d.,]*)/.exec(cells[0].text);
    if (quoted && !more.length && cell) {
      notices.push(
        canonical(quoted) === canonical(cell[1])
          ? 'Both files show the same amount.'
          : 'These files show different amounts. Check what each one records.'
      );
    }
  }
  return { quotes, notices };
}

/** @param {Question} asked */
const askedPeriod = (asked) =>
  asked.relative ||
  [asked.months.map(monthName).join(' and '), asked.year].filter(Boolean).join(' ');

/**
 * Never says a file lacks an amount: only the start of its text is stored.
 * @param {Question} asked
 * @param {any[]} sources
 * @param {any[]} leftOut
 */
function notFoundText(asked, sources, leftOut) {
  const when = askedPeriod(asked);
  const parts = [
    when
      ? `I could not find an amount for ${when} in the text I read.`
      : 'I could not find that amount in the text I read.'
  ];
  if (!asked.month) return parts[0];
  for (const source of sources.slice(0, 3)) {
    const periods = monthsIn(evidence(source)).filter((m) => m.role === 'period');
    if (new Set(periods.map((m) => m.month)).size !== 1 || periodOf(source, asked) !== 'other') {
      continue;
    }
    const year = periods.find((m) => m.year)?.year;
    parts.push(
      `${plainText(source.name)} is for ${[monthName(periods[0].month), year].filter(Boolean).join(' ')}.`
    );
  }
  const sheet = leftOut.find((s) => {
    const text = evidence(s);
    return (
      monthsIn(text).some((m) => isAskedMonth(m, asked)) &&
      asked.items.some((item) => names(text + ' ' + s.name, item))
    );
  });
  if (sheet) {
    parts.push(`${plainText(sheet.name)} mentions ${when}. Open it to see the figure.`);
  }
  return parts.join(' ');
}

/**
 * Remove every part of the reply with an amount its files do not support, and
 * say so when a kept amount cannot be tied to the month or the item.
 * @param {string} query
 * @param {Reply} reply
 * @param {any[]} sources - The files the model read
 * @param {any[]} [leftOut] - Spreadsheets that were kept from it
 * @returns {Reply}
 */
function checkFigures(query, reply, sources, leftOut = []) {
  const asked = readQuestion(query);
  const options = { names: sources.map((s) => s.name), counts: asked.counts };
  const given = new Set(amountsIn(query, { counts: true }).map(canonical));
  /** @param {string} item */
  const leftOutNames = (item) => leftOut.some((s) => names(evidence(s) + ' ' + s.name, item));
  const files = sources.map((source) => {
    const text = asked.counts ? digitsForWords(evidence(source)) : evidence(source);
    const every = text.split(LINES);
    // "Total amount due" is the total of one bill, not of several.
    const summaries = every.filter(
      (/** @type {string} */ line) =>
        asked.summary?.test(line) &&
        (asked.superlative || !/\b(due|payable|invoice total)\b/i.test(line))
    );
    // A receipt does not say which item is the dearest: caution, not removal.
    const unranked = asked.superlative && !summaries.length;
    const lines = asked.summary && !unranked ? summaries : every;
    /** @type {Map<string, string[]>} */
    const amounts = new Map();
    /** @type {Set<string>} */
    const money = new Set();
    for (const line of lines) {
      for (const amount of findAmounts(line, { counts: true })) {
        const key = canonical(amount.text);
        amounts.set(key, [...(amounts.get(key) || []), line]);
        const loose =
          Number(key) >= 100 &&
          !MEASURED.test(line.slice(amount.end)) &&
          !/[-#]\s?$/.test(line.slice(0, amount.index)) &&
          !/^-\d/.test(line.slice(amount.end));
        if (isMoney(amount.text) || loose) money.add(key);
      }
    }
    return {
      id: source.id,
      name: plainText(source.name),
      source,
      amounts,
      money,
      period: periodOf(source, asked),
      unranked,
      // "Car" in "car insurance" matters when a left-out sheet has it.
      missing: asked.items.find(
        (item) => !names(text + ' ' + source.name, item) && leftOutNames(item)
      ),
      namesItem:
        !asked.items.length || asked.items.some((item) => names(text + ' ' + source.name, item))
    };
  });
  const elsewhere = asked.items.some(leftOutNames);
  /** @type {Set<string>} */
  const cautions = new Set();
  let removed = false;
  let kept = false;

  /** @param {Item} item */
  const supported = (item) => {
    if (SPELLED_MONEY.test(item.text)) {
      removed = true;
      return false;
    }
    const all = findAmounts(item.text, options);
    if (!all.length) return true;
    const ids = [
      ...(item.citations || []),
      ...[...item.text.matchAll(/\[(doc-\d+)\]/g)].map((m) => m[1])
    ];
    const cited = files.filter((f) => ids.includes(f.id));
    const pool = cited.length ? cited : files;
    // "No, it was $142.18, not $200" may repeat the user's guess. "Yes, it
    // was $200" needs a file that says so.
    const own = all.filter((a) => !given.has(canonical(a.text)));
    const notes = [];
    for (const amount of own.length ? own : all) {
      const key = canonical(amount.text);
      // Asked about two months, each amount belongs to the month named last.
      const said = monthsIn(item.text.slice(0, amount.index)).filter((m) => m.role === 'period');
      const month = asked.months.length > 1 ? said[said.length - 1]?.month || 0 : asked.month;
      const question = { ...asked, month };
      const holders = pool
        .map((f) => {
          const lines = f.amounts.get(key);
          if (!lines || (isMoney(amount.text) && !f.money.has(key))) return null;
          const file = month === asked.month ? f.period : periodOf(f.source, question);
          return { ...f, period: periodOfAmount(lines, file, question) };
        })
        .filter((f) => f !== null)
        .filter(
          (f) =>
            f.period !== 'other' &&
            // The figure asked for may be in a spreadsheet instead.
            (f.namesItem || !elsewhere || (month > 0 && f.period === 'ok'))
        );
      if (!holders.length) {
        // A count of names in a file is not printed in it.
        const counted = asked.counts && !isMoney(amount.text) && Number(key) < 100;
        if (counted && !elsewhere && !pool.some((f) => f.amounts.has(key))) {
          notes.push('This count is not written in the files. Check it.');
          continue;
        }
        removed = true;
        return false;
      }
      const sure = asked.months.length < 2 || month > 0;
      const [file] = holders;
      if (file.unranked) {
        notes.push(`${file.name} does not say which amount is the highest or lowest. Check it.`);
      }
      if (sure && holders.some((f) => f.period === 'ok' && f.namesItem && !f.missing)) continue;
      const missing = file.missing || (file.namesItem ? '' : asked.items[0]);
      notes.push(
        missing
          ? `${file.name} does not mention "${missing}". Check that this is the right amount.`
          : `I could not confirm that this amount is for ${askedPeriod(asked)}. Check ${file.name}.`
      );
    }
    for (const note of notes) cautions.add(note);
    kept = true;
    return true;
  };

  const documentAnswer = reply.documentAnswer.filter(supported);
  const modelAnswer = reply.modelAnswer.filter(supported);
  const followUps = (reply.followUps || []).filter(
    (text) => !amountsIn(text, options).some((a) => !given.has(canonical(a)))
  );
  if (removed && !kept) {
    const quote = sources.map((s) => quoteItem(s, asked)).find(Boolean);
    return {
      documentAnswer: quote ? [quote] : [],
      modelAnswer: quote ? [] : [{ text: notFoundText(asked, sources, leftOut) }],
      followUps
    };
  }
  return {
    documentAnswer,
    modelAnswer: [...modelAnswer, ...[...cautions].map((text) => ({ text, notice: true }))],
    followUps
  };
}

module.exports = { checkFigures, otherFilesNote };
