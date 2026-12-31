/** @jest-environment node */
jest.unmock('fs');
jest.unmock('fs/promises');
jest.unmock('os');
jest.unmock('path');
jest.mock('xlsx-populate', () => jest.requireActual('xlsx-populate/lib/XlsxPopulate'));
const fs = require('fs/promises');
const path = require('path');
const XLSX = require('xlsx-populate');
const { getCanonicalFileId } = require('../../src/shared/pathSanitization');
const { answerSpreadsheetQuestion } = require('../../src/main/services/chat/SpreadsheetAnswer');

const UTILITIES = [
  ['Month', 'Electric bill', 'Water bill'],
  ['September', 118.2, 40.1],
  ['October', 125.75, 39.85],
  ['November', 97, 41.3]
];
const BUDGET = [
  ['Item', 'Budgeted per month'],
  ['Rent', 1500],
  ['Electric bill', 97],
  ['Water', 41]
];
const CLICKS = [
  ['Top queries', 'Clicks', 'Impressions'],
  ['prompt quorum voting', 15, 733],
  ['how to write system prompts', 44, 627]
];

let directory;
let count = 0;
beforeAll(async () => {
  directory = await fs.mkdtemp(path.join(await fs.realpath(__dirname), 'stack-figures-'));
});
afterAll(async () => {
  if (directory) await fs.rm(directory, { recursive: true, force: true });
});

const sourceFor = (file) => ({
  id: 'doc-' + ++count,
  fileId: getCanonicalFileId(file),
  path: file,
  name: path.basename(file)
});
async function text(name, content) {
  const folder = await fs.mkdtemp(path.join(directory, 'f-'));
  const file = path.join(folder, name);
  await fs.writeFile(file, content);
  return sourceFor(file);
}
async function xlsx(name, rows, extra = () => {}) {
  const folder = await fs.mkdtemp(path.join(directory, 'f-'));
  const book = await XLSX.fromBlankAsync();
  book.sheet(0).name('Data').cell('A1').value(rows);
  extra(book.sheet(0), book);
  const file = path.join(folder, name);
  await book.toFileAsync(file);
  return sourceFor(file);
}
const csv = (rows) => rows.map((r) => r.join(',')).join('\n') + '\n';
const answers = async (question, files) =>
  ((await answerSpreadsheetQuestion(question, files))?.documentAnswer || []).map((a) => a.text);

describe.each(['csv', 'xlsx'])('month rows and label rows in %s', (kind) => {
  let files;
  beforeAll(async () => {
    const make = (name, rows) =>
      kind === 'csv' ? text(name + '.csv', csv(rows)) : xlsx(name + '.xlsx', rows);
    files = [
      await make('utility expenses', UTILITIES),
      await make('household budget', BUDGET),
      await make('search export', CLICKS)
    ];
  });

  test.each([
    ['How much was my electric bill in October?', 'October — 125.75 electric bill', 'B3'],
    ['What was my electric bill in October?', 'October — 125.75 electric bill', 'B3'],
    ['How much did I pay for my electric bill in October?', '125.75', 'B3'],
    ['How much was my electric bill in November?', '97', 'B4'],
    ['How much do I budget for rent per month?', 'Rent — 1500 budgeted per month', 'B2'],
    ['What is my monthly rent budget?', 'Rent — 1500 budgeted per month', 'B2'],
    ['How many clicks did prompt quorum voting get?', '15 clicks', 'B2'],
    ['What is the total of my electric bills?', 'Total — 340.95 electric bill, 3 rows', 'B2:B4'],
    ['Total of my water bills', 'Total — 121.25 water bill, 3 rows', 'C2:C4'],
    ['What was my biggest electric bill?', 'October — 125.75 electric bill', 'B3']
  ])('%s', async (question, figure, cell) => {
    const found = await answers(question, files);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(figure);
    expect(found[0]).toContain(cell + ')');
  });

  test.each([
    'How much was my electric bill this month?',
    'How much was my electric bill last month?',
    'How much is my electric bill per month?',
    'How much was my electric bill?',
    'How much was my electric bill in December?',
    'How much was my electric bill in October 2025?',
    'How much was my gas bill in October?',
    'How much is my rent?',
    'Total electric bill for October and November',
    'Total clicks per query',
    'Total clicks by query',
    'How much did my electric bill go up in October?'
  ])('never picks a cell for: %s', async (question) => {
    expect(await answers(question, files)).toEqual([]);
  });

  test('points at a planned figure without stating it', async () => {
    const result = await answerSpreadsheetQuestion('How much is my rent?', files);
    expect(result.hint).toContain('lists Rent under "Budgeted per month"');
    expect(result.hint).not.toContain('1500');
  });
});

test('a column that names a payment is not confused with the bill', async () => {
  const file = await text('p.csv', 'Month,Electric bill,Electric bill paid\nOctober,120,100\n');
  expect(await answers('How much did I pay on my electric bill in October?', [file])).toEqual([]);
  expect((await answers('How much was my electric bill paid in October?', [file]))[0]).toContain(
    '100 electric bill paid'
  );
  expect((await answers('How much was my electric bill in October?', [file]))[0]).toContain('120');
});

test('uses years from the rows or the file name, and never picks between two', async () => {
  const both = await text(
    'two.csv',
    'Month,Electric bill\nOct 2025,90.00\nOct 2026,125.75\nNov 2026,\n'
  );
  const named = await text('utility-2025.csv', 'Month,Electric bill\nOctober,91.00\nTotal,91.00\n');
  expect(await answers('How much was my electric bill in October?', [both])).toEqual([]);
  expect((await answers('How much was my electric bill in October 2026?', [both]))[0]).toContain(
    '125.75'
  );
  expect(await answers('How much was my electric bill in November 2026?', [both])).toEqual([]);
  expect((await answers('How much was my electric bill in October 2025?', [named]))[0]).toContain(
    '91.00'
  );
  expect(await answers('How much was my electric bill in October?', [both, named])).toHaveLength(1);
});

test.each([
  [
    'semicolons and decimal commas',
    'Month;Electric bill\nOctober;1.118,20\nNovember;97,00\n',
    '1.118,20',
    'B2'
  ],
  ['tabs', 'Month\tElectric bill\nOctober\t125.75\n', '125.75', 'B2'],
  ['a sep line', 'sep=;\nMonth;Electric bill\nOctober;125,75\n', '125,75', 'B3'],
  ['a byte order mark and CRLF', '\uFEFFMonth,Electric bill\r\nOctober,125.75\r\n', '125.75', 'B2'],
  [
    'UTF-16',
    Buffer.from('\uFEFFMonth\tElectric bill\nOctober\t125.75\n', 'utf16le'),
    '125.75',
    'B2'
  ],
  ['quoted thousands', 'Month,Electric bill\nOctober,"$1,125.75"\n', '$1,125.75', 'B2'],
  ['dates', 'Date,Electric bill\n2026-10-01,125.75\n2026-11-01,97.00\n', '125.75', 'B2']
])('reads %s', async (_, content, shown, cell) => {
  const file = await text('u.csv', content);
  const found = await answers('How much was my electric bill in October?', [file]);
  expect(found).toHaveLength(1);
  expect(found[0]).toContain(shown + ' electric bill');
  expect(found[0]).toContain(cell + ')');
});

test.each([
  ['an unquoted thousands comma', 'Month,Electric bill\nOctober,1,125.75\n'],
  ['a short row', 'Month,Electric bill\nOctober,125.75\nNovember\n'],
  ['an open quote', 'Month,Electric bill\nOctober,"125.75\n'],
  ['a blank line in the middle', 'Month,Electric bill\nOctober,125.75\n\nNovember,97.00\n'],
  ['undecodable text', 'Month,Electric bill\nOctober,125.75\nNov\uFFFD,97.00\n'],
  ['a value without a label', 'Item,Electric bill\nOctober,125.75\n,97.00\n'],
  ['a repeated month', 'Month,Electric bill\nOctober,125.75\nOctober,97.00\n']
])('declines %s', async (_, content) => {
  const file = await text('u.csv', content);
  expect(await answers('How much was my electric bill in October?', [file])).toEqual([]);
});

test.each([
  ['mixed currencies', 'Month,Electric bill\nOctober,$125.75\nNovember,€97.00\n', '$125.75'],
  ['unclear separators', 'Month,Electric bill\nOctober,"1,234"\nNovember,"5,678"\n', '1,234']
])('quotes a cell but does no arithmetic with %s', async (_, content, shown) => {
  const file = await text('u.csv', content);
  expect((await answers('How much was my electric bill in October?', [file]))[0]).toContain(shown);
  expect(await answers('Total electric bill', [file])).toEqual([]);
  expect(await answers('Highest electric bill', [file])).toEqual([]);
});

test('adds decimals without rounding noise and keeps the currency', async () => {
  const file = await text('u.csv', 'Month,Electric bill\nOctober,$0.10\nNovember,$0.20\n');
  expect((await answers('Total electric bill', [file]))[0]).toContain('Total — $0.30 electric');
});

test('reads Excel date rows as months', async () => {
  const dates = [
    ['Month', 'Electric bill'],
    [new Date(2026, 9, 1), 125.75],
    [new Date(2026, 10, 1), 97]
  ];
  const file = await xlsx('dates.xlsx', dates, (sheet) =>
    sheet.range('A2:A3').style('numberFormat', 'mmm yyyy')
  );
  expect((await answers('How much was my electric bill in October?', [file]))[0]).toContain(
    '125.75'
  );
});

test('does not open a CSV whose identity does not match', async () => {
  const file = await text('u.csv', csv(UTILITIES));
  expect(
    await answers('How much was my electric bill in October?', [{ ...file, fileId: 'file:other' }])
  ).toEqual([]);
});

describe('which questions are about a spreadsheet', () => {
  const files = [
    {
      id: 'doc-1',
      fileId: 'x',
      path: 'C:\\x\\utility.csv',
      name: 'utility.csv',
      extractedText: 'Columns: Month | Electric bill\nOctober 125.75'
    },
    {
      id: 'doc-2',
      fileId: 'y',
      path: 'C:\\x\\sales.xlsx',
      name: 'sales.xlsx',
      extractedText: 'Columns: Region | Sales\nEast 5'
    }
  ];
  test.each([
    'Who is the sales manager?',
    'What does the sales agreement say about liability?',
    'Find documents about sales',
    'What are the top risks in the report?',
    'What are my top priorities?',
    'What does least privilege mean?',
    'What is the value proposition in the pitch deck?',
    'How do I pay my electric bill?',
    'What is the due date of my electric bill?',
    'Explain my electric bill',
    'Can my landlord raise the rent?'
  ])('leaves the regular chat alone: %s', async (question) => {
    expect(await answerSpreadsheetQuestion(question, files)).toBeNull();
  });
  test.each([
    'How much was my electric bill in October?',
    'Highest sales',
    'Which region has the most sales?',
    'What was my biggest electric bill?'
  ])('never lets the model guess from cells: %s', async (question) => {
    expect((await answerSpreadsheetQuestion(question, files)).documentAnswer).toEqual([]);
  });
  test.each([
    'What was my gas bill in October?',
    'What is my gas bill?',
    'Can you tell me my gas bill for October?',
    'Show me my gas bill for October',
    'My gas bill in October?',
    'Is my October gas bill over 100?'
  ])(
    'keeps the cells from the model for the same question in other words: %s',
    async (question) => {
      expect((await answerSpreadsheetQuestion(question, files)).documentAnswer).toEqual([]);
    }
  );
});

describe('totals and rankings are declined when they could mislead', () => {
  const ORDERS =
    'Order #,Date,Region,Product,Units,Sales\n1001,2026-01-03,North,Widget,5,500\n' +
    '1002,2026-01-09,South,Widget,3,450\n1003,2026-02-11,North,Gadget,1,100\n' +
    '1004,2026-02-15,South,Gadget,4,420\n1005,2026-03-02,East,Widget,6,600\n';
  const YEARS = 'Year,Quarter,Revenue\n2023,Q1,100\n2023,Q3,150\n2024,Q1,300\n2024,Q2,350\n';
  const STOCK = 'Product,Units,Units received,Units sold\nWidget,100,80,35\nGadget,50,50,10\n';
  const SPEND = 'Category,Amount\nRent,1500\nFood,600\nTotal expenses,2100\n';
  const PAYOUTS = 'Client,Currency,Amount\nAcme,USD,100\nBeta,EUR,200\n';
  const DEBITS = 'Payee,Debit\nLandlord,-1200.00\nCafe,-4.50\n';
  test.each([
    ['a repeated group', 'orders.csv', ORDERS, 'Which region had the most sales?'],
    [
      'a repeated month',
      'stores.csv',
      'Month,Store,Sales\nOctober,A,100\nOctober,B,300\n',
      'What are the average monthly sales?'
    ],
    [
      'a total for each group',
      'orders.csv',
      ORDERS,
      'What are the total sales for each of the regions?'
    ],
    ['order numbers', 'orders.csv', ORDERS, 'How many orders in total?'],
    [
      'invoice numbers',
      'i.csv',
      'Invoice,Client,Amount\n501,Acme,100\n502,Beta,200\n',
      'How many invoices in total?'
    ],
    [
      'running balances',
      'b.csv',
      'Date,Balance\n2026-01-01,3800.00\n2026-01-02,3710.30\n',
      'What is my total balance?'
    ],
    ['a year the rows state', 'sales 2023-2024.csv', YEARS, 'What was the total revenue in 2023?'],
    ['a row from another year', 'sales 2024.csv', YEARS, 'What was the revenue in Q2 2023?'],
    [
      'another column that fits better',
      'stock.csv',
      STOCK,
      'How many units of Widget were received?'
    ],
    ['another column in a total', 'stock.csv', STOCK, 'How many units have we sold in total?'],
    [
      'unpaid rows',
      'v.csv',
      'Vendor,Status,Bill\nAcme,Paid,100\nBeta,Unpaid,900\n',
      'What was the biggest bill I paid?'
    ],
    ['a worded total row', 's.csv', SPEND, 'What is the highest amount?'],
    ['a worded total row in a sum', 's.csv', SPEND, 'What is the total amount?'],
    ['a currency column', 'p.csv', PAYOUTS, 'What is the total amount?'],
    ['outflows as negatives', 'd.csv', DEBITS, 'What was my biggest debit?']
  ])('%s', async (_, name, content, question) => {
    expect(await answers(question, [await text(name, content)])).toEqual([]);
  });

  test('mixed currency formats in Excel', async () => {
    const file = await xlsx(
      'm.xlsx',
      [
        ['Client', 'Amount'],
        ['Acme', 100],
        ['Beta', 200]
      ],
      (sheet) => {
        sheet.cell('B2').style('numberFormat', '"$"#,##0.00');
        sheet.cell('B3').style('numberFormat', '[$€-2] #,##0.00');
      }
    );
    expect(await answers('What is the total amount?', [file])).toEqual([]);
  });

  test('no winner is named when a sheet that also has the column cannot be ranked', async () => {
    const file = await xlsx(
      'year.xlsx',
      [
        ['Month', 'Sales'],
        ['January', 100],
        ['February', 110]
      ],
      (_, book) =>
        book
          .addSheet('H2')
          .cell('A1')
          .value([
            ['Month', 'Sales'],
            ['July', 900],
            ['August', 'n/a']
          ])
    );
    expect(await answers('Which month had the highest sales?', [file])).toEqual([]);
    const total = await answerSpreadsheetQuestion('What are my total sales?', [file]);
    expect(total.documentAnswer[0].text).toContain('210');
    expect(total.modelAnswer[0].text).toContain('Only verified sheets are shown');
  });

  test('a list without numbers is ordinary chat', async () => {
    const file = await text('risks.csv', 'Risk,Owner,Severity\nLock-in,Dana,High\nDelay,Kim,Low\n');
    expect(await answerSpreadsheetQuestion('What are the top risks?', [file])).toBeNull();
  });
});

describe('everyday questions, with the indexed text the app has', () => {
  const indexed = async (name, content) => ({
    ...(await text(name, content)),
    extractedText: 'Columns: ' + content
  });
  const SPENDING =
    'Date,Description,Amount\n2026-11-02,Rent,1500.00\n2026-11-05,Groceries,120.50\n';
  test.each([
    ['What is the total amount?', '1620.50'],
    ['What is the largest amount?', '1500.00'],
    ['What is the average amount?', '810.25']
  ])('%s', async (question, figure) => {
    expect((await answers(question, [await indexed('nov.csv', SPENDING)]))[0]).toContain(figure);
  });
  test('a total without a named column is not left to the model', async () => {
    const file = await indexed('nov.csv', SPENDING);
    expect(
      (await answerSpreadsheetQuestion('What did I spend in total?', [file])).documentAnswer
    ).toEqual([]);
  });

  test.each([
    [
      'stock is not sales',
      'inventory.csv',
      'Product,Units,Price\nMug,100,12.50\nPlate,50,8.00\n',
      'How many units of Mug were sold?'
    ],
    [
      'unpaid is not received',
      'invoices.csv',
      'Client,Status,Amount\nAcme,Paid,1200.00\nBeta,Unpaid,800.00\n',
      'How much is the total amount I have received?'
    ],
    [
      'unit costs do not add up to a cost',
      'stock.csv',
      'Item,Quantity,Cost\nMug,100,4.50\nPlate,50,3.00\n',
      'What is the total cost?'
    ],
    [
      'quarters repeat the months',
      'q.csv',
      'Month,Sales\nJan,100\nFeb,200\nQ1,300\n',
      'What are my total sales?'
    ],
    [
      'a quarter is not a month',
      'q.csv',
      'Month,Sales\nJan,100\nFeb,200\nQ1,300\n',
      'What was the highest sales?'
    ]
  ])('%s', async (_, name, content, question) => {
    expect(await answers(question, [await indexed(name, content)])).toEqual([]);
  });

  test.each(['10/14/2026|11/14/2026', '"Oct 14, 2026"|"Nov 14, 2026"', '14 Oct 2026|14 Nov 2026'])(
    'finds October in rows dated %s',
    async (dates) => {
      const [first, second] = dates.split('|');
      const file = await indexed('d.csv', `Date,Electric bill\n${first},125.75\n${second},97.00\n`);
      expect((await answers('How much was my electric bill in October?', [file]))[0]).toContain(
        '125.75'
      );
    }
  );
  test('does not guess whether 10/11/2026 is in October', async () => {
    const file = await indexed(
      'd.csv',
      'Date,Electric bill\n10/11/2026,125.75\n11/11/2026,97.00\n'
    );
    expect(await answers('How much was my electric bill in October?', [file])).toEqual([]);
  });

  test.each([
    'What are my top priorities?',
    'Which task has the highest priority?',
    'Which sales reps are in the Boston office?',
    'Write an email to the sales team about the new office',
    'List the people on the sales team',
    'Tell me about sales',
    'Which documents are related to sales?',
    'Show me files about sales',
    'What is in the price list?',
    'What are my expense categories?',
    'What are my tax documents?',
    'my expenses'
  ])('stays an ordinary chat question: %s', async (question) => {
    const files = [
      await indexed('tasks.csv', 'Task,Owner,Priority\nMigrate,Kim,1\nTax prep,Al,3\n'),
      await indexed('contacts.csv', 'Name,Department,Office,Extension\nDana,Sales,Boston,12\n'),
      await indexed('prices.csv', 'Item,Price\nMug,12.50\n'),
      await indexed('expenses.csv', 'Expense,Category,Amount\nTax,Tax documents,40\n')
    ];
    expect(await answerSpreadsheetQuestion(question, files)).toBeNull();
  });
});
