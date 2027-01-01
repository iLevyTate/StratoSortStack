// @ts-check
/**
 * The words of a question about a figure: folded so that "bills" meets
 * "bill" and "budgeted" meets "budget", with month names turned into m1..m12.
 * Shared by the cell lookup and the check on the model's answer, so both read
 * a question the same way.
 */

const MONTHS =
  'january february march april may june july august september october november december'.split(
    ' '
  );

/** @type {Record<string, string>} */
const FORMS = {
  budgeted: 'budget',
  monthly: 'month',
  yearly: 'year',
  annual: 'year',
  annually: 'year',
  paid: 'pay',
  spent: 'spend',
  taxes: 'tax'
};

/** @param {unknown} value */
function words(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** 1 to 12, or 0 when the word is not a month. @param {string} word */
function monthNumber(word) {
  if (word === 'sept') return 9;
  return MONTHS.findIndex((m) => m === word || (word.length === 3 && m.startsWith(word))) + 1;
}

/** @param {number} month */
function monthName(month) {
  const name = MONTHS[month - 1] || '';
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** @param {string} word */
function fold(word) {
  if (Object.hasOwn(FORMS, word)) return FORMS[word];
  if (word.length <= 3 || word.endsWith('ss')) return word;
  return word.replace(/ies$/, 'y').replace(/s$/, '');
}

/**
 * "may", "march" and "mar" are ordinary words too. They count as months only
 * after a preposition or before a year.
 * @param {unknown} text
 */
function tokens(text) {
  const list = words(text).split(' ').filter(Boolean);
  return list.map((word, i) => {
    const month = monthNumber(word);
    const sure =
      !/^(may|mar|march)$/.test(word) ||
      /^(in|for|of|during)$/.test(list[i - 1] || '') ||
      /^(19|20)\d\d$/.test(list[i + 1] || '');
    return month && sure ? 'm' + month : fold(word);
  });
}

const GENERIC = new Set(
  (
    'bill cost price amount total payment fee charge balance month year expense statement much ' +
    'many how what which whats is was were are my the a an of in on for i we our did do does to ' +
    'pay spend owe due and at per it from get got file have has had that this last sum combined ' +
    'altogether average mean avg highest largest biggest greatest most top max maximum lowest ' +
    'smallest least fewest min minimum all across'
  )
    .split(' ')
    .map(fold)
);

/**
 * What the figure is of: "electric" in "my electric bill in October".
 * @param {string[]} list - From `tokens`
 */
function itemWords(list) {
  return list.filter((t) => t.length > 1 && !GENERIC.has(t) && !/^m?\d+$/.test(t));
}

/**
 * Text from a file is untrusted. In an answer it cannot supply citation
 * markers, links or extra lines.
 * @param {unknown} value
 * @param {number} [limit]
 */
function plainText(value, limit = 160) {
  return String(value ?? '')
    .replace(/[\p{Cc}\p{Cf}[\]<>]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
}

module.exports = { fold, itemWords, monthName, monthNumber, plainText, tokens, words };
