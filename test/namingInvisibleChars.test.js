/**
 * Suggested names drop characters that are invisible or reorder what a name
 * displays (a right-to-left override can make "invoice‮fdp.exe" read as
 * "invoiceexe.pdf"). 5.5.0 also dropped the zero-width non-joiner and joiner,
 * which are part of real text: Persian spelling uses the first and emoji
 * sequences the second, so renamed files came out misspelled. And a line
 * break in a model's subject joined the words instead of separating them.
 */
const { sanitizeSuggestedBaseName } = require('../src/shared/pathSanitization');
const { generateSuggestedNameFromAnalysis } = require('../src/shared/namingConventions');

const PERSIAN = 'نامه‌ها'; // "letters", written with a ZWNJ
const FAMILY = '\u{1F468}‍\u{1F469}‍\u{1F467}'; // one emoji, joined by ZWJs

const nameFor = (suggestedName) =>
  generateSuggestedNameFromAnalysis({
    originalFileName: 'scan.pdf',
    analysis: { suggestedName },
    settings: { convention: 'subject-date', separator: '-', dateFormat: 'YYYY-MM-DD' },
    // Local noon, so the date is the same in every time zone.
    fileTimestamps: { modified: new Date(2025, 2, 4, 12) }
  });

describe('sanitizeSuggestedBaseName', () => {
  test('keeps the joiners real text needs', () => {
    expect(sanitizeSuggestedBaseName(PERSIAN)).toBe(PERSIAN);
    expect(sanitizeSuggestedBaseName(`${FAMILY} Trip`)).toBe(`${FAMILY} Trip`);
  });

  test('still drops zero-width spaces and direction controls', () => {
    expect(sanitizeSuggestedBaseName('invoice‮fdp')).toBe('invoicefdp');
    expect(sanitizeSuggestedBaseName('in​voice‎')).toBe('invoice');
    expect(sanitizeSuggestedBaseName('⁦report⁩﻿')).toBe('report');
  });
});

describe('generateSuggestedNameFromAnalysis', () => {
  test('keeps the joiners real text needs', () => {
    expect(nameFor(PERSIAN)).toBe(`${PERSIAN}-2025-03-04.pdf`);
    expect(nameFor(`${FAMILY} Trip`)).toBe(`${FAMILY} Trip-2025-03-04.pdf`);
  });

  test('still drops direction controls', () => {
    expect(nameFor('invoice‮fdp')).toBe('invoicefdp-2025-03-04.pdf');
  });

  test('a line break or tab separates words', () => {
    expect(nameFor('Invoice\nAcme')).toBe('Invoice Acme-2025-03-04.pdf');
    expect(nameFor('Invoice\t\tAcme')).toBe('Invoice Acme-2025-03-04.pdf');
  });

  test('a byte-order mark inside a word leaves no space', () => {
    expect(nameFor('Inv﻿oice')).toBe('Invoice-2025-03-04.pdf');
    expect(nameFor('Invoice  Acme')).toBe('Invoice Acme-2025-03-04.pdf');
  });
});
