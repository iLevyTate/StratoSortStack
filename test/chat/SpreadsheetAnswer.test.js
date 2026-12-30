/** @jest-environment node */
jest.unmock('fs');
jest.unmock('fs/promises');
jest.unmock('os');
jest.unmock('path');
// Use the same parser as the desktop app instead of the global workbook stub.
jest.mock('xlsx-populate', () => jest.requireActual('xlsx-populate/lib/XlsxPopulate'));
const fs = require('fs/promises');
const path = require('path');
const XLSX = require('xlsx-populate');

const {
  getCanonicalFileId,
  validateFileOperationPath
} = require('../../src/shared/pathSanitization');
const { answerSpreadsheetQuestion } = require('../../src/main/services/chat/SpreadsheetAnswer');
const ChatService = require('../../src/main/services/ChatService');

const QUERY = 'Which search queries got the most clicks in the Search Console exports?';
let directory;
let source;

async function workbook(filename, rows, extra = () => {}) {
  const book = await XLSX.fromBlankAsync();
  const sheet = book.sheet(0).name('Queries');
  sheet.cell('A1').value(rows);
  extra(book, sheet);
  const file = path.join(directory, filename);
  await book.toFileAsync(file);
  return { id: 'doc-7', fileId: getCanonicalFileId(file), path: file, name: filename };
}

beforeAll(async () => {
  // On macOS the canonical OS temp path is under /private/var, a protected
  // system directory. Exercise the same access checks as a regular document.
  const parent = await fs.realpath(__dirname);
  directory = await fs.mkdtemp(path.join(parent, 'stack-workbooks-'));
  source = await workbook(
    'export.xlsx',
    [
      ['Top queries', 'Clicks', 'Impressions'],
      ['prompt quorum voting', 15, 733],
      ['how to write system prompts', 44, 627],
      ['prompt engineering examples', 2, 362]
    ],
    (book) =>
      book
        .addSheet('Pages')
        .cell('A1')
        .value([
          ['Top pages', 'Clicks', 'Impressions'],
          ['/pricing', 500, 998]
        ])
  );
  const access = await validateFileOperationPath(source.path, {
    requireExists: true,
    checkSymlinks: true,
    requireAbsolute: true
  });
  if (!access.valid) throw new Error(`Workbook fixture is inaccessible: ${access.error}`);
});
afterAll(async () => {
  if (directory) await fs.rm(directory, { recursive: true, force: true });
});

test('the query worksheet wins on clicks and excludes unrelated page totals', async () => {
  const result = await answerSpreadsheetQuestion(QUERY, [source]);
  expect(result.documentAnswer).toEqual([
    {
      text: 'how to write system prompts — 44 clicks (export.xlsx, Queries!B3) [doc-7]',
      citations: ['doc-7']
    }
  ]);
});
test.each([
  ['How many clicks did prompt quorum voting get?', '15 clicks', 'B2'],
  ['How many impressions did prompt quorum voting get?', '733 impressions', 'C2'],
  ['Which search query got the fewest clicks?', '2 clicks', 'B4'],
  ['Total clicks across search queries', '61 clicks', 'B2:B4'],
  ['Average impressions across search queries', '574 impressions', 'C2:C4']
])('%s', async (question, amount, reference) => {
  const response = await answerSpreadsheetQuestion(question, [source]);
  const answer = response.documentAnswer.find((x) => x.text.includes('Queries!'));
  expect(answer.text).toContain(amount);
  expect(answer.text).toContain('Queries!' + reference + ')');
  expect(answer.citations).toEqual(['doc-7']);
});
test('preserves offset coordinates, reordered headings, zero counts, ties and stable citations', async () => {
  const book = await XLSX.fromBlankAsync();
  book
    .sheet(0)
    .name('By label')
    .cell('AA9')
    .value([
      ['Item', 'Views', 'Units'],
      ['First', 12, 0],
      ['Second', 1, 0]
    ]);
  const file = path.join(directory, 'offset.xlsx');
  await book.toFileAsync(file);
  const result = await answerSpreadsheetQuestion('Which item sold the most units?', [
    { ...source, path: file, name: 'offset.xlsx', fileId: getCanonicalFileId(file) }
  ]);
  expect(result.documentAnswer.map((x) => x.text)).toEqual([
    'First — 0 units (offset.xlsx, By label!AC10) [doc-7]',
    'Second — 0 units (offset.xlsx, By label!AC11) [doc-7]'
  ]);
});
test.each([
  [
    'duplicate headers',
    [
      ['Top queries', 'Clicks', 'Clicks'],
      ['A', 23, 4]
    ]
  ],
  [
    'partially missing data',
    [
      ['Top queries', 'Clicks'],
      ['A', 20],
      ['B', null]
    ]
  ],
  [
    'mixed units',
    [
      ['Top queries', 'Clicks'],
      ['A', 20],
      ['B', 'unknown']
    ]
  ],
  [
    'total row',
    [
      ['Top queries', 'Clicks'],
      ['A', 4],
      ['Total', 4]
    ]
  ],
  [
    'missing metric',
    [
      ['Top queries', 'Impressions'],
      ['A', 733]
    ]
  ]
])('abstains on %s instead of ranking an incomplete column', async (name, rows) => {
  const file = await workbook(name + '.xlsx', rows);
  const result = await answerSpreadsheetQuestion(QUERY, [file]);
  expect(result.documentAnswer).toEqual([]);
  expect(result.modelAnswer[0].text).toContain('could not verify');
});
test.each([
  ['header row', (sheet) => sheet.row(1).hidden(true)],
  ['winning row', (sheet) => sheet.row(3).hidden(true)],
  ['zero-height row', (sheet) => sheet.row(3).height(0)],
  ['label column', (sheet) => sheet.column('A').hidden(true)],
  ['metric column', (sheet) => sheet.column('B').hidden(true)],
  ['zero-width column', (sheet) => sheet.column('B').width(0)],
  [
    'worksheet',
    (sheet, book) => {
      book.addSheet('Cover');
      sheet.hidden(true);
    }
  ],
  ['incomplete record', (sheet) => sheet.cell('C4').value(900)]
])('declines a ranking when data is hidden or incomplete (%s)', async (name, edit) => {
  const file = await workbook(
    name + '.xlsx',
    [
      ['Top queries', 'Clicks', 'Impressions'],
      ['visible', 15, 733],
      ['private', 44, 627]
    ],
    (book, sheet) => edit(sheet, book)
  );
  const result = await answerSpreadsheetQuestion(QUERY, [file]);
  expect(result.documentAnswer).toEqual([]);
  expect(result.modelAnswer[0].text).toContain('could not verify');
});
test('does not trust a formula, a mismatched source id or a missing file', async () => {
  const formula = await workbook(
    'formula.xlsx',
    [
      ['Top queries', 'Clicks'],
      ['A', 22],
      ['B', 0]
    ],
    (_, s) => s.cell('B3').formula('B2*2')
  );
  for (const s of [
    formula,
    { ...source, fileId: 'file:other' },
    { ...source, path: path.join(directory, 'missing.xlsx') }
  ]) {
    expect((await answerSpreadsheetQuestion(QUERY, [s])).documentAnswer).toEqual([]);
  }
});
test('does not open a workbook redirected by a linked parent directory', async () => {
  const target = path.join(directory, 'target');
  const alias = path.join(directory, 'alias');
  await fs.mkdir(target);
  await fs.copyFile(source.path, path.join(target, source.name));
  await fs.symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const file = path.join(alias, source.name);
  const redirected = { ...source, path: file, fileId: getCanonicalFileId(file) };
  const result = await answerSpreadsheetQuestion(QUERY, [redirected]);
  expect(result.documentAnswer).toEqual([]);
  expect(result.modelAnswer[0].text).toContain('could not verify');
});
test('lookup resolves the row heading even when numeric columns come first', async () => {
  const book = await workbook('reordered.xlsx', [
    ['Clicks', 'Impressions', 'Top queries'],
    [15, 733, 'prompt quorum voting']
  ]);
  const result = await answerSpreadsheetQuestion('How many clicks did prompt quorum voting get?', [
    book
  ]);
  expect(result.documentAnswer[0].text).toBe(
    'prompt quorum voting — 15 clicks (reordered.xlsx, Queries!A2) [doc-7]'
  );
});
test.each([
  'What are the total clicks for Canada?',
  'Total clicks by query',
  'Which search queries got the highest clicks in May?',
  'Most clicks and impressions?',
  'How many clicks did prompt quorum voting get in July?',
  'Which query received the most clicks last week?'
])('declines an ambiguous metric or unsupported filter: %s', async (query) => {
  const result = await answerSpreadsheetQuestion(query, [source]);
  expect(result.documentAnswer).toEqual([]);
  expect(result.modelAnswer[0].text).toContain('could not verify');
});
test.each([
  'Summarize the sales reports',
  'Which sales reports are most relevant?',
  'How many files mention clicks?'
])('keeps narrative and file questions on the regular chat path: %s', async (query) => {
  expect(await answerSpreadsheetQuestion(query, [source])).toBeNull();
});
test('unrelated chat stays on the normal model path', async () => {
  expect(
    await answerSpreadsheetQuestion('Which documents are the most relevant?', [source])
  ).toBeNull();
  expect(await answerSpreadsheetQuestion('Summarize these files', [source])).toBeNull();
  expect(await answerSpreadsheetQuestion(QUERY, [{ ...source, path: 'report.txt' }])).toBeNull();
});
test('the live search, prompt selection and streaming interface use verified cells without generating text', async () => {
  const llamaService = { analyzeText: jest.fn(), generateTextStreaming: jest.fn() };
  const searchService = {
    hybridSearch: jest.fn().mockResolvedValue({
      success: true,
      results: [
        {
          id: source.fileId,
          score: 0.96,
          metadata: {
            name: source.name,
            path: source.path,
            summary: 'search queries',
            extractedText: 'prompt quorum voting 15 733'
          },
          matchDetails: { hybrid: { vectorRawScore: 0.92 } }
        }
      ],
      meta: { mode: 'hybrid' }
    }),
    chunkSearch: jest.fn().mockResolvedValue([])
  };
  const service = new ChatService({ llamaService, searchService, settingsService: {} });
  try {
    const events = [];
    await service.queryStreaming({
      query: QUERY,
      onEvent: (e) => events.push(e),
      responseMode: 'fast',
      sessionId: 'book'
    });
    const text = events
      .filter((e) => e.type === 'chunk')
      .map((e) => e.text)
      .join('');
    expect(text).toContain('44 clicks');
    expect(text).not.toContain('733 clicks');
    const done = events.find((e) => e.type === 'done');
    expect(done.meta.spreadsheetCalculation).toBe(true);
    expect(done.response.documentAnswer[0].citations).toEqual([done.sources[0].id]);
    const result = await service.query({
      sessionId: 'book',
      query: 'How many clicks did prompt quorum voting get?',
      responseMode: 'deep'
    });
    expect(result.response.documentAnswer[0].text).toContain('15 clicks');
    expect(llamaService.generateTextStreaming).not.toHaveBeenCalled();
    expect(llamaService.analyzeText).not.toHaveBeenCalled();
  } finally {
    service.dispose();
  }
});

describe('when no cell can be verified and other files were found', () => {
  const QUESTION = 'How much was my electric bill in November?';
  const BILL_TEXT = 'City Power statement for November. Amount due 142.18';
  const SHEET_TEXT = 'Rent 1500 Electric 97';
  const REFUSAL = 'could not verify that figure';
  const NOTICE = 'Spreadsheets were left out of this answer';
  const REPLY = JSON.stringify({
    documentAnswer: [{ text: 'The November bill was 142.18', citations: ['doc-1'] }],
    modelAnswer: [],
    followUps: []
  });

  function hit(name, extractedText) {
    const file = path.join(directory, name);
    return {
      id: getCanonicalFileId(file),
      score: 0.96,
      metadata: { name, path: file, summary: extractedText, extractedText },
      matchDetails: { hybrid: { vectorRawScore: 0.92 } }
    };
  }

  function chat(results) {
    const llamaService = {
      analyzeText: jest.fn(async () => ({ success: true, response: REPLY })),
      generateTextStreaming: jest.fn(async ({ onToken }) => {
        onToken?.(REPLY);
        return { response: REPLY };
      })
    };
    const searchService = {
      hybridSearch: jest.fn(async () => ({ success: true, results, meta: { mode: 'hybrid' } })),
      chunkSearch: jest.fn(async () => [])
    };
    const service = new ChatService({ llamaService, searchService, settingsService: {} });
    jest.spyOn(service, '_resolveGenerateBackend').mockReturnValue(null);
    return { service, llamaService };
  }

  const answerText = ({ documentAnswer, modelAnswer }) =>
    [...documentAnswer, ...modelAnswer].map((item) => item.text).join('\n');

  test.each(['budget.xlsx', 'budget.xls', 'budget.xlsm', 'budget.ods', 'budget.csv', 'budget.tsv'])(
    'reads the bill in a PDF found next to %s',
    async (name) => {
      if (name === 'budget.xlsx') {
        await workbook(name, [
          ['Item', 'Monthly'],
          ['Rent', 1500],
          ['Electric', 97]
        ]);
      }
      const { service, llamaService } = chat([
        hit(name, SHEET_TEXT),
        hit('electric bill.pdf', BILL_TEXT)
      ]);
      try {
        const result = await service.query({ sessionId: name, query: QUESTION });
        const [prompt] = llamaService.analyzeText.mock.calls[0];
        expect(prompt).toContain('Amount due 142.18');
        // The model must not see spreadsheet text it could guess a number from.
        expect(prompt).not.toContain(SHEET_TEXT);
        expect(prompt).not.toContain(name);
        expect(prompt).toContain('NUMBER CHECK');
        const text = answerText(result.response);
        expect(text).toContain('142.18');
        expect(text).not.toContain(REFUSAL);
        expect(text).toContain(NOTICE);
        expect(result.sources.map((s) => s.name)).toEqual(['electric bill.pdf']);
        expect(result.meta.spreadsheetCalculation).toBeUndefined();
      } finally {
        service.dispose();
      }
    }
  );

  test('streams the same answer', async () => {
    const { service, llamaService } = chat([
      hit('electric bill.pdf', BILL_TEXT),
      hit('budget.csv', SHEET_TEXT)
    ]);
    try {
      const events = [];
      await service.queryStreaming({
        sessionId: 'stream',
        query: QUESTION,
        onEvent: (e) => events.push(e)
      });
      const [{ prompt }] = llamaService.generateTextStreaming.mock.calls[0];
      expect(prompt).toContain('Amount due 142.18');
      expect(prompt).not.toContain(SHEET_TEXT);
      const done = events.find((e) => e.type === 'done');
      expect(answerText(done.response)).toContain('142.18');
      expect(answerText(done.response)).toContain(NOTICE);
      expect(done.sources.map((s) => s.name)).toEqual(['electric bill.pdf']);
    } finally {
      service.dispose();
    }
  });

  test('still declines when only spreadsheets were found', async () => {
    const { service, llamaService } = chat([hit('budget.csv', SHEET_TEXT)]);
    try {
      const result = await service.query({ sessionId: 'only', query: QUESTION });
      expect(answerText(result.response)).toContain(REFUSAL);
      expect(llamaService.analyzeText).not.toHaveBeenCalled();
    } finally {
      service.dispose();
    }
  });

  test('a verified cell still answers without the model when a PDF is found too', async () => {
    const { service, llamaService } = chat([
      hit('electric bill.pdf', BILL_TEXT),
      hit('export.xlsx', 'prompt quorum voting 15 733')
    ]);
    try {
      const result = await service.query({
        sessionId: 'cells',
        query: 'How many clicks did prompt quorum voting get?'
      });
      expect(answerText(result.response)).toContain('15 clicks');
      expect(answerText(result.response)).not.toContain(NOTICE);
      expect(llamaService.analyzeText).not.toHaveBeenCalled();
    } finally {
      service.dispose();
    }
  });

  const UTILITIES = 'Month,Electric bill\nOctober,125.75\nNovember,97.00\n';
  const NOVEMBER_BILL =
    'Electric bill\nStatement for November 2026\nYour November electric bill is $142.18.';
  async function onDisk(name) {
    await fs.writeFile(path.join(directory, name), UTILITIES);
    return hit(name, UTILITIES);
  }

  test('a CSV cell answers October, and the bill is quoted beside November', async () => {
    const { service, llamaService } = chat([
      await onDisk('utilities.csv'),
      hit('electric bill.pdf', NOVEMBER_BILL)
    ]);
    try {
      const october = await service.query({
        sessionId: 'csv',
        query: 'How much was my electric bill in October?'
      });
      expect(answerText(october.response)).toContain('October — 125.75 electric bill');
      expect(answerText(october.response)).not.toContain('142.18');
      const events = [];
      await service.queryStreaming({
        sessionId: 'csv',
        query: QUESTION,
        onEvent: (e) => events.push(e)
      });
      const { response, sources } = events.find((e) => e.type === 'done');
      expect(answerText(response)).toContain('97.00 electric bill');
      expect(answerText(response)).toContain('says: "Your November electric bill is $142.18."');
      expect(answerText(response)).toContain('These files show different amounts.');
      expect(sources).toHaveLength(2);
      expect(llamaService.analyzeText).not.toHaveBeenCalled();
      expect(llamaService.generateTextStreaming).not.toHaveBeenCalled();
      // The next prompt may go to a cloud provider: no cell value in it.
      const memory = await service._getSessionMemory('csv');
      const history = await service._getHistoryText(memory);
      expect(history).toContain('Answered from spreadsheet cells');
      expect(history).not.toMatch(/125\.75|97\.00|142\.18/);
    } finally {
      service.dispose();
    }
  });

  test('a wrong amount from the model is never shown, streamed or remembered', async () => {
    const wrong = JSON.stringify({
      documentAnswer: [
        { text: 'Your electric bill in October was $142.18.', citations: ['doc-1'] }
      ],
      modelAnswer: [],
      followUps: []
    });
    const { service, llamaService } = chat([
      hit('utilities.xls', UTILITIES),
      hit('electric bill.pdf', NOVEMBER_BILL)
    ]);
    llamaService.analyzeText.mockResolvedValue({ success: true, response: wrong });
    llamaService.generateTextStreaming.mockImplementation(async ({ onToken }) => {
      onToken?.(wrong);
      return { response: wrong };
    });
    try {
      const query = 'How much was my electric bill in October?';
      const events = [];
      await service.queryStreaming({
        sessionId: 'wrong',
        query,
        onEvent: (e) => events.push(e)
      });
      expect(JSON.stringify(events.filter((e) => e.type === 'chunk'))).not.toContain('142.18');
      const plain = await service.query({ sessionId: 'wrong', query });
      for (const response of [events.find((e) => e.type === 'done').response, plain.response]) {
        expect(answerText(response)).not.toContain('142.18');
        expect(answerText(response)).toContain('I could not find an amount for October');
        expect(answerText(response)).toContain('utilities.xls mentions October.');
        expect(answerText(response)).toContain(NOTICE);
      }
      const history = await service._getHistoryText(await service._getSessionMemory('wrong'));
      expect(history).not.toContain('142.18');
    } finally {
      service.dispose();
    }
  });

  test('finds the cell in a spreadsheet the prompt had no room for', async () => {
    const { service, llamaService } = chat([
      hit('policy.pdf', 'Policy text'),
      await onDisk('u.csv')
    ]);
    const build = service._buildPrompt.bind(service);
    jest.spyOn(service, '_buildPrompt').mockImplementation((options) => {
      const built = build(options);
      return { ...built, keptSourceIds: built.keptSourceIds.slice(0, 1) };
    });
    try {
      const result = await service.query({
        sessionId: 'budget',
        query: 'What was my electric bill in October?'
      });
      expect(answerText(result.response)).toContain('125.75');
      expect(result.sources.map((s) => s.name)).toContain('u.csv');
      expect(llamaService.analyzeText).not.toHaveBeenCalled();
    } finally {
      service.dispose();
    }
  });

  test('earlier answers about a spreadsheet stay out of a prompt that leaves it out', async () => {
    const { service, llamaService } = chat([
      hit('utilities.xls', UTILITIES),
      hit('electric bill.pdf', NOVEMBER_BILL)
    ]);
    llamaService.analyzeText.mockResolvedValueOnce({
      success: true,
      response: JSON.stringify({ documentAnswer: [{ text: 'October was 125.75', citations: [] }] })
    });
    try {
      await service.query({ sessionId: 'past', query: 'Describe the utilities file' });
      await service.query({ sessionId: 'past', query: 'How much was my electric bill in August?' });
      expect(llamaService.analyzeText.mock.calls[1][0]).not.toContain('125.75');
    } finally {
      service.dispose();
    }
  });
});
