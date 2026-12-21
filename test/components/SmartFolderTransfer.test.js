import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { filesIpc, smartFoldersIpc } from '../../src/renderer/services/ipc';
import { saveNamingDefaults } from '../../src/renderer/store/slices/uiSlice';
import SmartFolderTransfer from '../../src/renderer/components/setup/SmartFolderTransfer';
import { CSV_TEMPLATE, parseConfig } from '../../src/shared/smartFolderTransfer';

jest.mock(
  '../../src/renderer/components/ui/Modal',
  () =>
    ({ children }) =>
      children
);
jest.mock('../../src/renderer/components/ui/Button', () => ({ children, disabled, onClick }) => (
  <button type="button" disabled={disabled} onClick={onClick}>
    {children}
  </button>
));
jest.mock('../../src/renderer/store/hooks', () => ({
  useAppDispatch: () => jest.fn(() => ({ unwrap: () => Promise.resolve() })),
  useAppSelector: (selector) => selector()
}));
jest.mock('../../src/renderer/store/slices/uiSlice', () => ({
  selectNamingDefaults: () => ({
    convention: 'keep-original',
    dateFormat: 'YYYYMMDD',
    caseConvention: 'snake_case',
    separator: ''
  }),
  saveNamingDefaults: jest.fn()
}));
jest.mock('../../src/renderer/store/selectors', () => ({
  selectRedactPaths: () => false
}));
jest.mock('../../src/renderer/services/ipc', () => ({
  filesIpc: { selectDirectory: jest.fn() },
  smartFoldersIpc: { get: jest.fn(), add: jest.fn() }
}));

const existing = { name: 'Invoices', path: '/workspace/Finance/Invoices' };
const naming = {
  namingConvention: 'keep-original',
  dateFormat: 'YYYYMMDD',
  caseConvention: 'snake_case',
  separator: ''
};
const config = (folders) =>
  JSON.stringify({
    format: 'stratosort-smart-folders',
    version: 1,
    folders,
    namingDefaults: naming
  });

function setup(folders = []) {
  const onRefresh = jest.fn().mockResolvedValue(undefined);
  const props = { folders, onClose: jest.fn(), onRefresh };
  const view = render(<SmartFolderTransfer {...props} />);
  return { ...view, props, onRefresh };
}

function paste(text) {
  fireEvent.change(screen.getByLabelText(/Configuration \(paste/), { target: { value: text } });
}

function confirm() {
  fireEvent.click(screen.getByLabelText(/I reviewed the destinations/));
}

beforeEach(() => {
  jest.clearAllMocks();
  smartFoldersIpc.get.mockResolvedValue([]);
  smartFoldersIpc.add.mockResolvedValue({ success: true });
  filesIpc.selectDirectory.mockResolvedValue({ success: true, path: '/workspace' });
});

describe('Smart Folder transfer dialog', () => {
  test('CSV file selection, base directory, confirmation and serial add', async () => {
    const { onRefresh } = setup();
    const file = new File([CSV_TEMPLATE], 'folders.csv', { type: 'text/csv' });
    file.text = jest.fn().mockResolvedValue(CSV_TEMPLATE);
    fireEvent.change(screen.getByLabelText('Smart Folder configuration file'), {
      target: { files: [file] }
    });
    await screen.findByText(/Correct invalid records/);
    fireEvent.click(screen.getByRole('button', { name: 'Choose base directory' }));
    await screen.findByText('/workspace/Finance/Invoices');
    const submit = screen.getByRole('button', { name: 'Import 2 destinations' });
    expect(submit.disabled).toBe(true);
    expect(smartFoldersIpc.add).not.toHaveBeenCalled();
    confirm();
    fireEvent.click(submit);
    await screen.findByText(/2 added; 0 skipped; 0 failed/);
    expect(smartFoldersIpc.add.mock.calls.map(([folder]) => folder.path)).toEqual([
      '/workspace/Finance/Invoices',
      '/workspace/Research'
    ]);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(saveNamingDefaults).not.toHaveBeenCalled();
  });

  test('a Windows wildcard blocks the entire preview until corrected', () => {
    setup();
    paste('name,path\nBefore,C:\\Before\nInvalid,C:\\bad*path\nAfter,C:\\After');
    expect(screen.getAllByText('ready')).toHaveLength(2);
    expect(screen.getByText('invalid')).toBeTruthy();
    expect(screen.queryByLabelText(/I reviewed/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Import 2 destinations' }).disabled).toBe(true);
    expect(smartFoldersIpc.add).not.toHaveBeenCalled();
  });

  test('renders structured add errors as text and continues the batch', async () => {
    setup();
    smartFoldersIpc.add.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({
      success: false,
      error: {
        code: 'INVALID_PATH',
        message: 'Destination refused',
        details: { reason: 'private' }
      }
    });
    paste('name,path\nBefore,C:\\Before\nRefused,C:\\Refused\nAfter,C:\\After');
    confirm();
    fireEvent.click(screen.getByRole('button', { name: 'Import 3 destinations' }));
    await screen.findByText(/2 added; 0 skipped; 1 failed/);
    expect(screen.getByText('Destination refused')).toBeTruthy();
    expect(screen.queryByText(/private/)).toBeNull();
    expect(smartFoldersIpc.add).toHaveBeenCalledTimes(3);
  });

  test('a changing preview invalidates prior approval', () => {
    const { rerender, props } = setup();
    paste('name,path\nInvoices,/workspace/Finance/Invoices\nResearch,/workspace/Research');
    confirm();
    expect(screen.getByRole('button', { name: 'Import 2 destinations' }).disabled).toBe(false);
    rerender(<SmartFolderTransfer {...props} folders={[existing]} />);
    expect(screen.getByRole('button', { name: 'Import 1 destination' }).disabled).toBe(true);
    expect(screen.getByLabelText(/I reviewed the destinations/).checked).toBe(false);
    expect(smartFoldersIpc.add).not.toHaveBeenCalled();
  });

  test('a fresh IPC conflict blocks the stale plan without creating directories', async () => {
    setup();
    paste('name,path\nInvoices,/workspace/Finance/Invoices');
    confirm();
    smartFoldersIpc.get.mockResolvedValueOnce([existing]);
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 destination' }));
    await screen.findByText(/Folders changed since preview/);
    expect(smartFoldersIpc.add).not.toHaveBeenCalled();
  });

  test('JSON import skips existing destinations, saves naming only by opt-in', async () => {
    smartFoldersIpc.get.mockResolvedValue([existing]);
    setup([existing]);
    paste(config([existing, { name: 'Research', path: '/workspace/Research' }]));
    fireEvent.click(screen.getByLabelText(/Also replace application-wide naming defaults/));
    confirm();
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 destination' }));
    await screen.findByText('File naming defaults saved.');
    expect(smartFoldersIpc.add).toHaveBeenCalledTimes(1);
    expect(smartFoldersIpc.add).toHaveBeenCalledWith({
      name: 'Research',
      path: '/workspace/Research',
      description: '',
      keywords: []
    });
    expect(saveNamingDefaults).toHaveBeenCalledWith(naming);
    expect(screen.getByText(/1 added; 1 skipped; 0 failed/)).toBeTruthy();
  });

  test('a refused destination is reported and naming defaults remain unchanged', async () => {
    setup();
    smartFoldersIpc.add.mockResolvedValueOnce({ success: false, error: 'Not writable' });
    paste(config([existing]));
    fireEvent.click(screen.getByLabelText(/Also replace application-wide naming defaults/));
    confirm();
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 destination' }));
    await screen.findByText('Naming defaults not changed because a destination failed.');
    expect(screen.getByText('Not writable')).toBeTruthy();
    expect(saveNamingDefaults).not.toHaveBeenCalled();
  });

  test('export downloads reimportable JSON without local metadata', async () => {
    smartFoldersIpc.get.mockResolvedValue([
      { ...existing, id: 'local-id', description: 'Vendor bills', keywords: ['invoice'] },
      { name: 'Uncategorized', path: '/workspace/Other' }
    ]);
    setup();
    // jsdom supplies DOM anchors and Blob, but not native download URLs.
    const createUrl = URL.createObjectURL;
    const revokeUrl = URL.revokeObjectURL;
    URL.createObjectURL = jest.fn(() => 'blob:smart-folders');
    URL.revokeObjectURL = jest.fn();
    let filename;
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
      filename = this.download;
    });
    try {
      fireEvent.click(screen.getByLabelText('Include application-wide naming defaults'));
      fireEvent.click(screen.getByRole('button', { name: 'Export JSON' }));
      await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
      expect(filename).toBe('stratosort-smart-folders.json');
      const blob = URL.createObjectURL.mock.calls[0][0];
      const text = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsText(blob);
      });
      expect(parseConfig(text)).toEqual({
        folders: [{ ...existing, description: 'Vendor bills', keywords: ['invoice'] }],
        naming
      });
      await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:smart-folders'), {
        timeout: 2000
      });
    } finally {
      click.mockRestore();
      URL.createObjectURL = createUrl;
      URL.revokeObjectURL = revokeUrl;
    }
  });
});
