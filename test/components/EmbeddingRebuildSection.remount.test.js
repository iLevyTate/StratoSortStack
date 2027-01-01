/**
 * @jest-environment jsdom
 *
 * Settings unmounts a section when another category is opened, and a full
 * rebuild runs for minutes. Coming back, the section's own "rebuilding" flag
 * is gone, so the button read "Rebuild all embeddings" again and a click was
 * refused with "Another rebuild operation is in progress". The stats call
 * names the rebuild that holds the lock; the buttons follow it.
 */
import React from 'react';
import { render, screen, act, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';

const mockGetStatsCached = jest.fn();

jest.mock('../../src/shared/logger', () => ({
  createLogger: () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() })
}));

jest.mock('../../src/renderer/services/ipc', () => ({
  embeddingsIpc: {
    getStatsCached: (...args) => mockGetStatsCached(...args),
    invalidateStatsCache: jest.fn()
  }
}));

jest.mock('../../src/renderer/store/hooks', () => ({
  useAppSelector: (selector) => selector()
}));

jest.mock('../../src/renderer/store/selectors', () => ({
  selectIsAnalyzing: () => false,
  selectAnalysisProgress: () => ({ current: 0, total: 0 })
}));

jest.mock('lucide-react', () => ({
  ChevronDown: (props) => <svg {...props} />
}));

jest.mock('../../src/renderer/components/ui/Button', () => ({
  __esModule: true,
  default: ({ children, leftIcon: _l, rightIcon: _r, isLoading: _i, variant: _v, ...props }) => (
    <button {...props}>{children}</button>
  )
}));

jest.mock('../../src/renderer/components/ui/Switch', () => ({
  __esModule: true,
  default: () => null
}));

jest.mock('../../src/renderer/components/ui/Modal', () => ({
  ConfirmModal: ({ isOpen, onConfirm, confirmText }) =>
    isOpen ? <button onClick={onConfirm}>{confirmText}</button> : null
}));

jest.mock('../../src/renderer/components/settings/SettingsCard', () => ({
  __esModule: true,
  default: ({ children }) => <section>{children}</section>
}));

jest.mock('../../src/renderer/components/settings/SettingsGroup', () => ({
  __esModule: true,
  default: ({ children }) => <div>{children}</div>
}));

jest.mock('../../src/renderer/components/settings/SettingRow', () => ({
  __esModule: true,
  default: ({ description, children }) => (
    <div>
      <p>{description}</p>
      {children}
    </div>
  )
}));

jest.mock('../../src/renderer/components/ui/Typography', () => ({
  Caption: ({ children }) => <span>{children}</span>,
  Text: ({ as: Component = 'span', children, variant: _v, ...rest }) => (
    <Component {...rest}>{children}</Component>
  )
}));

import EmbeddingRebuildSection from '../../src/renderer/components/settings/EmbeddingRebuildSection';

const stats = (overrides = {}) => ({
  success: true,
  files: 120,
  folders: 6,
  smartFolderCount: 6,
  initialized: true,
  rebuildOperation: null,
  ...overrides
});

const mount = async (addNotification = jest.fn()) => {
  render(<EmbeddingRebuildSection addNotification={addNotification} />);
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
};

describe('embeddings maintenance, opened while a rebuild is already running', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockGetStatsCached.mockReset();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('a full rebuild keeps its button busy after the panel is reopened', async () => {
    mockGetStatsCached.mockResolvedValue(stats({ rebuildOperation: 'FULL_REBUILD' }));
    await mount();

    const button = screen.getByRole('button', { name: /Rebuilding/ });
    expect(button).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent(/running in the background/);
  });

  test('another rebuild holding the lock disables the button without renaming it', async () => {
    mockGetStatsCached.mockResolvedValue(stats({ rebuildOperation: 'REANALYZE_ALL' }));
    await mount();

    expect(screen.getByRole('button', { name: 'Rebuild all embeddings' })).toBeDisabled();
    // A greyed-out button with no reason reads as broken.
    expect(screen.getByRole('status')).toHaveTextContent(/Another embeddings task is running/);
  });

  test('with no rebuild running the button is ready', async () => {
    mockGetStatsCached.mockResolvedValue(stats());
    await mount();

    expect(screen.getByRole('button', { name: 'Rebuild all embeddings' })).toBeEnabled();
  });

  test('a watcher still loading does not tell users to set up their existing folders again', async () => {
    const previous = window.electronAPI;
    const reanalyzeAll = jest.fn().mockResolvedValue({
      success: false,
      errorCode: 'WATCHER_NOT_AVAILABLE',
      error: 'Smart folder watcher not available. Configure smart folders first.'
    });
    const notify = jest.fn();
    mockGetStatsCached.mockResolvedValue(stats());
    window.electronAPI = { ...previous, embeddings: { reanalyzeAll } };
    try {
      await mount(notify);
      fireEvent.click(screen.getByRole('button', { name: 'Show advanced options' }));
      fireEvent.click(screen.getByRole('button', { name: 'Reanalyze all files (slow)' }));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Reanalyze all' }));
      });
      expect(reanalyzeAll).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenCalledWith(
        'The Smart Folder watcher is unavailable. Wait a moment and try again.',
        'error'
      );
    } finally {
      window.electronAPI = previous;
    }
  });
});
