/** @jest-environment node */
const {
  MAX_BYTES,
  CSV_TEMPLATE,
  parseConfig,
  planImport,
  exportConfig,
  applyImport
} = require('../../src/shared/smartFolderTransfer');

const naming = {
  namingConvention: 'keep-original',
  dateFormat: 'YYYYMMDD',
  caseConvention: 'snake_case',
  separator: ''
};
const invoice = {
  name: 'Invoices',
  path: 'Finance/Invoices',
  description: 'Vendor bills',
  keywords: ['invoice']
};
const wrap = (folders, namingDefaults) =>
  JSON.stringify({
    format: 'stratosort-smart-folders',
    version: 1,
    folders,
    ...(namingDefaults ? { namingDefaults } : {})
  });

describe('Smart Folder transfer', () => {
  test('CSV template is valid and relative paths resolve beneath selected directory', () => {
    const { folders } = parseConfig(CSV_TEMPLATE);
    const plan = planImport(folders, [], '/home/user/Documents');
    expect(plan.map((p) => p.status)).toEqual(['ready', 'ready']);
    expect(plan[0].folder.path).toBe('/home/user/Documents/Finance/Invoices');
  });

  test('quoted commas, escaped quotes, multiline cells, BOM and CRLF', () => {
    const { folders } = parseConfig(
      '\uFEFFname,path,description,keywords\r\nInvoices,Finance/Invoices,"Bills, ""paid""\r\nor due",invoice; receipt\r\n'
    );
    expect(folders).toEqual([
      { ...invoice, description: 'Bills, "paid"\r\nor due', keywords: ['invoice', 'receipt'] }
    ]);
  });

  test.each([
    'name,path\nInvoices,"unterminated',
    'name,path,path\nInvoices,a,b',
    'name,path\nInvoices',
    'name,path\nInvoices,a,b',
    'name,path\nInvoices,"a"z',
    '{"format":"stratosort-smart-folders","version":2,"folders":[]}'
  ])('rejects invalid config: %s', (value) => {
    expect(() => parseConfig(value)).toThrow();
  });

  test('size and row bounds', () => {
    expect(() => parseConfig('x'.repeat(MAX_BYTES + 1))).toThrow(/1 MiB/);
    expect(() => parseConfig(wrap(Array(1001).fill(invoice)))).toThrow(/1000/);
  });

  test('JSON round-trip only exports allowlisted configuration and optional naming', () => {
    const record = { ...invoice, path: '/home/user/Invoices' };
    const exported = exportConfig(
      [
        { ...record, id: 'local-id', apiKey: 'secret', usageCount: 99 },
        { name: 'Uncategorized', path: '/home/user/Other' }
      ],
      naming
    );
    expect(parseConfig(exported)).toEqual({ folders: [record], naming });
    expect(exported).not.toMatch(/local-id|secret|Uncategorized|usageCount/);
  });

  test('naming defaults are strict, including empty separator', () => {
    expect(parseConfig(wrap([], naming)).naming).toEqual(naming);
    expect(() => parseConfig(wrap([], { ...naming, separator: '/' }))).toThrow(/naming/);
    expect(() => parseConfig(wrap([], { ...naming, apiKey: 'secret' }))).toThrow(/naming/);
  });

  test.each([
    '../outside',
    'a/../outside',
    'a/./b',
    'C:folder',
    '\\\\?\\C:\\test',
    '/a/../b',
    '\0bad'
  ])('blocks unsafe path %s', (path) => {
    expect(planImport([{ ...invoice, path }], [], '/home/user')[0].status).toBe('invalid');
  });

  test.each([
    'C:\\Work\\bad*path',
    'D:/Work/a?b/Invoices',
    '\\\\server\\share\\bad|path',
    '//server/share/a<b',
    'C:\\Work\\stream:data',
    'bad*path',
    'parent./child',
    'parent /child',
    'NUL.txt/child'
  ])('rejects invalid Windows path components before adding %s', (path) => {
    const [row] = planImport([{ ...invoice, path }], [], 'C:\\Work');
    expect(row.status).toBe('invalid');
    expect(row.message).toMatch(/Windows/);
  });

  test('Windows component rules do not reject POSIX filenames', () => {
    const [row] = planImport([{ ...invoice, path: 'a*b' }], [], '/home/user');
    expect(row.status).toBe('ready');
  });

  test('requires base for relative paths and supports Windows/UNC destinations', () => {
    expect(planImport([invoice], [], '')[0].status).toBe('invalid');
    expect(planImport([invoice], [], 'C:\\Users\\Example')[0].folder.path).toBe(
      'C:\\Users\\Example\\Finance\\Invoices'
    );
    expect(
      planImport([{ ...invoice, path: '\\\\server\\share\\Invoices' }], [], '')[0].status
    ).toBe('ready');
  });

  test('invalid, reserved and silently truncated names are rejected', () => {
    const plan = planImport(
      ['CON', 'Uncategorized', 'Work > Projects', ''].map((name) => ({ ...invoice, name })),
      [],
      '/home/user'
    );
    expect(plan.map((p) => p.status)).toEqual(['invalid', 'invalid', 'invalid', 'invalid']);
  });

  test('skip existing and intra-batch name/path conflicts; do not mutate existing', () => {
    const existing = [{ name: 'Invoices', path: 'C:\\Work\\Invoices' }];
    const plan = planImport(
      [
        { name: 'Bills', path: 'c:/work/invoices' },
        { name: 'Invoices and receipts', path: 'C:\\New\\Receipts' },
        { name: 'Research', path: 'C:\\New\\Research' },
        { name: 'Studies', path: 'c:/new/research' }
      ],
      existing,
      ''
    );
    expect(plan.map((p) => p.status)).toEqual(['skipped', 'skipped', 'ready', 'skipped']);
    expect(existing).toEqual([{ name: 'Invoices', path: 'C:\\Work\\Invoices' }]);
  });

  test('reject unknown fields and malformed descriptions/keywords', () => {
    const plan = planImport(
      [
        { ...invoice, isDefault: true },
        { ...invoice, description: 42 },
        { ...invoice, keywords: ['x'.repeat(201)] }
      ],
      [],
      '/home/user'
    );
    expect(plan.every((p) => p.status === 'invalid')).toBe(true);
  });

  test.each([null, {}, { message: { details: 'private' } }, { message: ' ' }])(
    'falls back to plain text for an unusable IPC error %j',
    async (error) => {
      const plan = planImport([invoice], [], 'C:\\Work');
      const [row] = await applyImport(plan, async () => ({ success: false, error }));
      expect(row).toMatchObject({ status: 'failed', message: 'Folder was not added.' });
    }
  );

  test('sequential add reports partial failures, skips and uncertain IPC outcomes', async () => {
    const rows = [
      { row: 1, status: 'ready', folder: { ...invoice, path: '/home/user/Invoices' } },
      { row: 2, status: 'skipped' },
      { row: 3, status: 'ready', folder: { name: 'Research', path: '/home/user/Research' } },
      { row: 4, status: 'ready', folder: { name: 'Travel', path: '/home/user/Travel' } }
    ];
    const add = jest
      .fn()
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false, error: 'Not writable' })
      .mockRejectedValueOnce(new Error('timeout'));
    const progress = jest.fn();
    const results = await applyImport(rows, add, progress);
    expect(add.mock.calls.map(([folder]) => folder.name)).toEqual([
      'Invoices',
      'Research',
      'Travel'
    ]);
    expect(results.map((p) => p.status)).toEqual(['added', 'skipped', 'failed', 'failed']);
    expect(results[2].message).toBe('Not writable');
    expect(results[3].message).toMatch(/Refresh before retrying/);
    expect(progress).toHaveBeenCalledTimes(4);
  });
});
