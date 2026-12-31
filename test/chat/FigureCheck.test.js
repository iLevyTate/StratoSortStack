/** @jest-environment node */
const { checkFigures, otherFilesNote } = require('../../src/main/services/chat/FigureCheck');

const BILL = `City Power & Light
Electric bill
Statement for November 2026. Account 000-TEST
Previous balance $131.05
Electricity used: 804 kWh $126.40
Delivery and taxes $15.78
Amount due December 14, 2026 $142.18
Your November electric bill is $142.18.`;
const NO_SUMMARY = BILL.replace(/\nYour.*/, '');
const LAYOUTS = {
  'as written': BILL,
  'without a summary line': NO_SUMMARY,
  'on one line': NO_SUMMARY.replace(/\n/g, ' '),
  'labels before amounts':
    'Previous balance\nAmount due December 14, 2026\nStatement for November 2026\nElectric bill\n$131.05\n$142.18',
  'pay by': NO_SUMMARY.replace('Amount due December', 'Please pay by December'),
  'due date column': NO_SUMMARY.replace(
    'Amount due December 14, 2026 $142.18',
    'Due Date   Service Address   Total\nDecember 14, 2026   12 Main St   $142.18'
  )
};
const LEFT_OUT = [
  {
    name: 'utility.xls',
    extractedText: 'Columns: Month | Electric bill | Water bill\nOctober 125.75'
  }
];
const src = (extractedText, name = 'City Power.pdf') => [{ id: 'doc-1', name, extractedText }];
const reply = (text, model = []) => ({
  documentAnswer: text ? [{ text, citations: ['doc-1'] }] : [],
  modelAnswer: model.map((t) => ({ text: t })),
  followUps: []
});
const shown = (r) => [...r.documentAnswer, ...r.modelAnswer].map((i) => i.text).join('\n');
const NOVEMBER = 'How much was my electric bill in November?';
const OCTOBER = 'How much was my electric bill in October?';
const DECEMBER = 'How much was my electric bill in December?';
const check = (q, parsed, sources) => checkFigures(q, parsed, sources, LEFT_OUT);

describe.each(Object.entries(LAYOUTS))('a November bill %s', (_, text) => {
  test('November is kept without a caution', () => {
    const result = check(NOVEMBER, reply('It was $142.18.'), src(text));
    expect(shown(result)).toBe('It was $142.18.');
  });
  test.each([OCTOBER, DECEMBER])('never answers %s', (question) => {
    const result = check(question, reply('Your electric bill was $142.18.'), src(text));
    expect(shown(result)).not.toMatch(/\d\.\d\d/);
    expect(shown(result)).toContain('I could not find an amount for');
    expect(shown(result)).toContain('City Power.pdf is for November 2026.');
  });
});

test('says which left-out spreadsheet mentions the month', () => {
  expect(shown(check(OCTOBER, reply('$142.18'), src(BILL)))).toContain(
    'utility.xls mentions October. Open it to see the figure.'
  );
});

test('removes invented amounts from both parts of the reply and from follow-ups', () => {
  const parsed = reply('Rent is about $1,234', ['between $800 to over $2,000']);
  parsed.followUps = ['Is $800 too much?', 'Where is the lease?'];
  const result = check('How much do I budget for rent per month?', parsed, src(BILL));
  expect(shown(result)).not.toMatch(/\d{3}/);
  expect(result.followUps).toEqual(['Where is the lease?']);
});

test('does not call one bill the total', () => {
  const result = check('What is the total of my electric bills?', reply('$142.18'), src(BILL));
  expect(shown(result)).not.toContain('142.18');
});

test('an amount seen only in the written summary is not evidence', () => {
  const [source] = src('Electric bill, November 2026');
  const result = check(NOVEMBER, reply('It was $142.18'), [
    { ...source, summary: 'about $142.18', snippet: '$142.18' }
  ]);
  expect(shown(result)).not.toContain('142.18');
});

test('a recurring amount is kept with a caution', () => {
  const lease = 'Residential lease commencing January 1, 2026. Monthly rent $1,500.';
  const result = check(
    'How much rent do I owe in October?',
    reply('Your rent is $1,500 per month.'),
    src(lease, 'lease.pdf')
  );
  expect(shown(result)).toContain('$1,500');
  expect(shown(result)).toContain(
    'I could not confirm that this amount is for October. Check lease.pdf.'
  );
  expect(result.modelAnswer.every((i) => i.notice)).toBe(true);
});

test('a file that never names the item gets a caution', () => {
  const result = check(
    NOVEMBER,
    reply('$142.18'),
    src('Statement for November 2026. Amount due $142.18', 'statement.pdf')
  );
  expect(shown(result)).toContain('statement.pdf does not mention "electric".');
});

test.each([
  ['a decimal comma', 'It was 142,18 €'],
  ['percentages and citations', 'It was $142.18 [doc-1], relevance 76%'],
  ['no figure at all', 'I could not find that number in the files I could read.']
])('leaves %s alone', (_, text) => {
  expect(shown(check(NOVEMBER, reply(text), src(BILL)))).toBe(text);
});

test('another year is not the same bill', () => {
  const result = check(
    'How much was my electric bill in November 2025?',
    reply('It was $142.18'),
    src(BILL)
  );
  expect(shown(result)).not.toContain('142.18');
});

describe('what another file says beside a cell answer', () => {
  const cell = [{ text: 'November — 97 electric bill (u.csv, B4) [doc-2]', citations: ['doc-2'] }];
  test('quotes the bill word for word and says the amounts differ', () => {
    const note = otherFilesNote(NOVEMBER, cell, src(BILL));
    expect(note.quotes).toEqual([
      {
        text: 'City Power.pdf says: "Your November electric bill is $142.18." [doc-1]',
        citations: ['doc-1']
      }
    ]);
    expect(note.notices).toEqual([
      'These files show different amounts. Check what each one records.'
    ]);
  });
  test('says when they agree', () => {
    const same = [{ text: 'November — 142.18 electric bill (u.csv, B4) [doc-2]', citations: [] }];
    expect(otherFilesNote(NOVEMBER, same, src(BILL)).notices).toEqual([
      'Both files show the same amount.'
    ]);
  });
  test('quotes nothing for another month or an unrelated file', () => {
    expect(otherFilesNote(OCTOBER, cell, src(BILL)).quotes).toEqual([]);
    expect(otherFilesNote(NOVEMBER, cell, src('Offer for November: $10.00')).quotes).toEqual([]);
  });
  test('only points at the bill for a total', () => {
    const note = otherFilesNote('What is the total of my electric bills?', cell, src(BILL));
    expect(note.quotes).toEqual([]);
    expect(note.notices).toEqual([
      'City Power.pdf also mentions this. It is not part of this figure.'
    ]);
  });
  test('a quote cannot carry citation markers or markup', () => {
    const [quote] = otherFilesNote(
      NOVEMBER,
      cell,
      src('Your November electric bill is $142.18 [doc-9] <b>now</b>.')
    ).quotes;
    expect(quote.text).not.toMatch(/doc-9\]|<b>/);
  });
});

describe('amounts that look supported but are not', () => {
  const PLAIN = `City Power & Light
Electric bill
Statement for November 2026
Account 4417-203
Service address 1250 Main St
Electricity used: 804 kWh $126.40
Rate $0.157 per kWh
Total amount due December 14, 2026 $142.18`;
  const LEASE = 'Residential lease. Monthly rent $1,500. 2 bedrooms.';
  test.each([
    ['usage line', '\nUsage comparison: October 790 kWh, November 804 kWh', 'October'],
    ['rate change', '\nNew rates took effect in October 2026.', 'October'],
    ['capitals', '\nPAYMENTS MAY BE MADE ONLINE OR BY MAIL', 'May'],
    ['a first name', '\nCustomer: April Jones', 'April']
  ])('another month named in passing: %s', (_, extra, month) => {
    const q = `How much was my electric bill in ${month}?`;
    expect(shown(check(q, reply('It was $142.18.'), src(PLAIN + extra)))).not.toContain('142.18');
  });
  test.each([
    'It was 95 dollars.',
    'It was USD 95.',
    'It was ninety-five dollars.',
    'It was $804.',
    'It was $1,250.',
    'It was $157.',
    'Electric bill, November 72.50.'
  ])('%s', (text) => {
    expect(shown(check(NOVEMBER, reply(text), src(PLAIN)))).not.toContain(text);
  });
  test.each(['Your rent is 2000 dollars.', 'Your rent is $2k per month.'])('%s', (text) => {
    const q = 'How much is my rent per month?';
    expect(shown(check(q, reply(text), src(LEASE, 'lease.pdf')))).not.toContain(text);
  });
  test('a guess in the question is not evidence', () => {
    const q = 'How much was my electric bill in November, was it $200?';
    expect(shown(check(q, reply('Yes, it was $200.'), src(PLAIN)))).not.toContain('Yes');
    const right = 'No, it was $142.18, not $200.';
    expect(shown(check(q, reply(right), src(PLAIN)))).toBe(right);
  });
  test('one bill with a total line is still not the total of the bills', () => {
    const q = 'How much is the total of my electric bills?';
    expect(shown(check(q, reply('It is $142.18.'), src(PLAIN)))).not.toContain('142.18');
  });
  test('a billing period written as dates names its month', () => {
    for (const period of [
      'Billing period: November 1, 2026 to November 30, 2026',
      'Billing period 11/01/2026 - 11/30/2026'
    ]) {
      const bill = src(PLAIN.replace('Statement for November 2026', period));
      expect(shown(check(OCTOBER, reply('It was $142.18.'), bill))).not.toContain('142.18');
      expect(shown(check(NOVEMBER, reply('It was $142.18.'), bill))).toBe('It was $142.18.');
    }
  });
  test('10/2026 is October', () => {
    const q = 'How much was my electric bill in 10/2026?';
    expect(shown(check(q, reply('It was $142.18.'), src(PLAIN)))).not.toContain('142.18');
  });
  test('two months are checked one by one', () => {
    const q = 'How much were my electric bills in October and November?';
    const both = [
      ...src('Electric bill\nStatement for October 2026\nAmount due $131.05', 'oct.pdf'),
      { ...src(PLAIN, 'nov.pdf')[0], id: 'doc-2' }
    ];
    const swapped = 'October was $142.18 and November was $131.05.';
    const right = 'October was $131.05 and November was $142.18.';
    const say = (text) => ({
      documentAnswer: [{ text, citations: ['doc-1', 'doc-2'] }],
      modelAnswer: []
    });
    expect(shown(check(q, say(swapped), both))).not.toContain(swapped);
    expect(shown(check(q, say(right), both))).toBe(right);
  });
  test('"last month" is kept with a caution', () => {
    const result = check('How much was my electric bill last month?', reply('$142.18'), src(PLAIN));
    expect(shown(result)).toContain('I could not confirm that this amount is for last month.');
  });
});

describe('correct answers that must survive', () => {
  test('amounts beside a month name', () => {
    const list = 'Electric bill history 2026\nOctober 4,310.00\nNovember 5,200.00\nDecember 97.10';
    expect(shown(check(NOVEMBER, reply('It was $5,200.00.'), src(list)))).toBe('It was $5,200.00.');
    expect(shown(check(NOVEMBER, reply('It was $200.00.'), src(list)))).not.toContain(
      'was $200.00'
    );
    expect(shown(check(NOVEMBER, reply('It was $4,310.00.'), src(list)))).not.toContain(
      'was $4,310.00'
    );
  });
  test('a statement line that starts with a date', () => {
    const q = 'How much was the payroll deposit in November?';
    const text = 'Bank statement November 2026\nNov 28 1450.00 Payroll deposit\nNov 30 60.00 Water';
    expect(shown(check(q, reply('It was $1,450.00.'), src(text)))).toBe('It was $1,450.00.');
  });
  test.each([
    ['How many days notice does the lease require?', 'It requires 60 days notice.'],
    ['How many pets does the lease allow?', 'The lease allows 2 pets.']
  ])('%s', (q, text) => {
    const lease = 'The lease needs sixty days notice before moving out. The lease allows two pets.';
    expect(shown(check(q, reply(text), src(lease, 'lease.pdf')))).toBe(text);
  });
});

describe('everyday answers that are right', () => {
  const EXPENSES = [
    {
      name: 'expenses.csv',
      extractedText: 'Columns: Category | Budget\nTaxes 6000\nCar insurance 95'
    }
  ];
  const run = (q, text, file, name = 'file.pdf') =>
    checkFigures(q, reply(text), src(file, name), EXPENSES);
  test.each([
    [
      'How much tax did I pay in 2025?',
      'It was $8,412.',
      'Form 1040 Income Tax Return 2025\nTotal tax 8,412\nDate signed April 10, 2026'
    ],
    [
      'How much is the 2027 membership?',
      'It is $120.00.',
      'Membership renewal 2027. Annual fee $120.00. Please pay by December 31, 2026.'
    ],
    ['How much did I pay in taxes?', 'You paid $8,412.00.', 'Form 1040\nTotal tax $8,412.00'],
    [
      'What is the minimum payment on my card?',
      'It is $35.00.',
      'Card statement\nMinimum payment due $35.00\nNew balance $812.44'
    ]
  ])('%s', (q, text, file) => {
    expect(shown(run(q, text, file))).toBe(text);
  });
  test('a year the file does not cover is still refused', () => {
    const file = 'Form 1040 Income Tax Return 2025\nTotal tax 8,412\nDate signed April 10, 2026';
    expect(shown(run('How much tax did I pay in 2023?', 'It was $8,412.', file))).not.toContain(
      '8,412'
    );
  });
  test('a count of listed things is kept with a caution', () => {
    const text = '4 people attended: Dana, Kim, Al and Jo.';
    const result = run(
      'How many people attended the kickoff meeting?',
      text,
      'Kickoff meeting. Attendees: Dana, Kim, Al, Jo.'
    );
    expect(shown(result)).toContain(text);
    expect(shown(result)).toContain('This count is not written in the files. Check it.');
  });
  test('the dearest item is kept, but the file does not say it is', () => {
    const result = run(
      'How much is the most expensive item on the receipt?',
      'The lamp, $89.99.',
      'Receipt\nCable $12.00\nLamp $89.99'
    );
    expect(shown(result)).toContain('$89.99');
    expect(shown(result)).toContain('does not say which amount');
  });
  test('another kind of insurance gets a caution', () => {
    const result = run(
      'How much is my car insurance?',
      'It is $1,240.00.',
      'Homeowners insurance policy\nAnnual premium $1,240.00',
      'home.pdf'
    );
    expect(shown(result)).toContain('home.pdf does not mention "car".');
  });
});
