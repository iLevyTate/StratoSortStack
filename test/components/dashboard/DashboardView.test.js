/**
 * @jest-environment jsdom
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';

const mockDispatch = jest.fn();
let mockState = {};

jest.mock('../../../src/renderer/store/hooks', () => ({
  useAppDispatch: jest.fn(() => mockDispatch),
  useAppSelector: jest.fn((selector) => selector(mockState))
}));

// The phase rule (getPhaseNavigation) is the real one, so the routing tests
// below pin the same prerequisites the phase tabs enforce.
jest.mock('../../../src/renderer/store/slices/uiSlice', () => ({
  ...jest.requireActual('../../../src/renderer/store/slices/uiSlice'),
  setPhase: jest.fn((phase) => ({ type: 'ui/setPhase', payload: phase })),
  setViewMode: jest.fn((mode) => ({ type: 'ui/setViewMode', payload: mode })),
  setCameFromDashboard: jest.fn((value) => ({
    type: 'ui/setCameFromDashboard',
    payload: value
  }))
}));

const mockNotification = { showInfo: jest.fn() };
let mockUndoRedoExecuting = false;

jest.mock('../../../src/renderer/components/UndoRedoSystem', () => ({
  useUndoRedo: jest.fn(() => ({ isExecuting: mockUndoRedoExecuting }))
}));

jest.mock('../../../src/renderer/contexts/NotificationContext', () => ({
  useNotification: jest.fn(() => mockNotification)
}));

// Each selector reads from the controllable mockSelectorValues object so a test
// can tune the rendered numbers/lists without standing up a real store.
let mockSelectorValues = {};

jest.mock('../../../src/renderer/store/selectors', () => ({
  selectFileStats: () => mockSelectorValues.fileStats,
  selectSmartFolders: () => mockSelectorValues.smartFolders,
  selectOrganizedFiles: () => mockSelectorValues.organizedFiles,
  selectOrganizedCount: () =>
    Array.isArray(mockSelectorValues.organizedFiles) ? mockSelectorValues.organizedFiles.length : 0,
  selectMovedCount: () =>
    (mockSelectorValues.organizedFiles || []).filter((file) => !file.duplicateRemoval).length,
  selectLastOrganizeRun: () => mockSelectorValues.lastOrganizeRun,
  selectLastOrganizeRunFiles: () => mockSelectorValues.lastOrganizeRunFiles || [],
  selectFilesWithAnalysis: () => mockSelectorValues.filesWithAnalysis,
  selectIsAnalyzing: () => mockSelectorValues.isAnalyzing,
  selectAnalysisProgress: () => mockSelectorValues.analysisProgress,
  selectRedactPaths: () => mockSelectorValues.redactPaths
}));

const mockFormatDisplayFileName = jest.fn((name) => name);

jest.mock('../../../src/renderer/utils/pathDisplay', () => ({
  formatDisplayFileName: (...args) => mockFormatDisplayFileName(...args)
}));

// Capture the drop callback the dashboard hands to useDragAndDrop so a test can
// invoke it directly — the hook's DOM-event parsing is covered by its own tests.
let capturedDropHandler = null;
let mockIsDragging = false;
jest.mock('../../../src/renderer/hooks/useDragAndDrop', () => ({
  useDragAndDrop: (onFilesDropped) => {
    capturedDropHandler = onFilesDropped;
    return { isDragging: mockIsDragging, dragProps: { 'data-testid': 'dashboard-dropzone' } };
  }
}));

jest.mock('../../../src/renderer/components/discover/AnalysisProgress', () => ({
  __esModule: true,
  default: () => <div data-testid="analysis-progress" />
}));

// KnowledgeStatsCard does an async fetch on mount; stub it out so DashboardView
// tests remain synchronous and don't need electronAPI wiring.
jest.mock('../../../src/renderer/components/dashboard/KnowledgeStatsCard', () => ({
  __esModule: true,
  default: () => <div data-testid="knowledge-stats-card" />
}));

jest.mock('../../../src/renderer/components/ui/Card', () => ({
  __esModule: true,
  default: ({ children, as, onClick, type }) =>
    as === 'button' ? (
      <button type={type || 'button'} data-testid="card-button" onClick={onClick}>
        {children}
      </button>
    ) : (
      <div data-testid="card">{children}</div>
    )
}));

jest.mock('../../../src/renderer/components/ui/Button', () => ({
  __esModule: true,
  // Strip design-system-only props (variant/size/leftIcon/...) so they don't leak
  // onto the DOM node and trip React's unknown-attribute warning.
  default: ({ children, onClick, type }) => (
    <button type={type || 'button'} onClick={onClick}>
      {children}
    </button>
  )
}));

jest.mock('../../../src/renderer/components/ui/StatusBadge', () => ({
  __esModule: true,
  default: ({ children, variant }) => (
    <span data-testid="status-badge" data-variant={variant}>
      {children}
    </span>
  )
}));

jest.mock('../../../src/renderer/components/layout/Stack', () => ({
  __esModule: true,
  default: ({ children }) => <div>{children}</div>
}));

jest.mock('../../../src/renderer/components/ui/AlertBox', () => ({
  __esModule: true,
  default: ({ children }) => <div role="alert">{children}</div>
}));

jest.mock('../../../src/renderer/components/ui/StateMessage', () => ({
  __esModule: true,
  default: ({ title, description, action }) => (
    <div data-testid="empty-state">
      <span>{title}</span>
      <span>{description}</span>
      {action}
    </div>
  )
}));

jest.mock('../../../src/renderer/components/ui/Typography', () => ({
  // Honor `as` so heading-outline oracles (U-T8) see the real tag levels.
  Heading: ({ children, as: Component = 'h2' }) => <Component>{children}</Component>,
  Text: ({ children }) => <span>{children}</span>,
  Caption: ({ children }) => <small>{children}</small>,
  SectionLabel: ({ children, as: Component = 'h2' }) => <Component>{children}</Component>
}));

// Any lucide icon resolves to an empty span so icon names never need to be
// enumerated as the design's icon set evolves.
jest.mock('lucide-react', () => {
  const ReactLib = require('react');
  return new Proxy({}, { get: () => () => ReactLib.createElement('span') });
});

import DashboardView from '../../../src/renderer/components/dashboard/DashboardView';
import { formatDateTime } from '../../../src/renderer/utils/format';

const DEFAULT_FOLDERS = [
  { id: 'fin', name: 'Financial', description: 'Invoices, receipts' },
  { id: 'work', name: 'Work', description: 'Contracts, reports' },
  { id: 'shots', name: 'Screenshots', description: 'PNG & JPG' },
  { id: 'pers', name: 'Personal', description: 'IDs, letters' },
  { id: 'media', name: 'Media', description: 'Video & audio' },
  { id: 'inbox', name: 'Inbox', description: 'Unsorted' }
];

function setupState({
  currentPhase = 'welcome',
  fileStats = { total: 0, ready: 0, failed: 0, pending: 0 },
  smartFolders = DEFAULT_FOLDERS,
  organizedFiles = [],
  filesWithAnalysis = [],
  isAnalyzing = false,
  analysisProgress = null,
  redactPaths = false,
  isOrganizing = false,
  isLoading = false,
  lastOrganizeRun = null,
  lastOrganizeRunFiles = [],
  queue = []
} = {}) {
  // DashboardView only renders in dashboard view mode.
  mockState = {
    ui: { currentPhase, viewMode: 'dashboard', isOrganizing, isLoading },
    files: { selectedFiles: queue }
  };
  mockSelectorValues = {
    fileStats,
    smartFolders,
    organizedFiles,
    filesWithAnalysis,
    isAnalyzing,
    analysisProgress,
    redactPaths,
    lastOrganizeRun,
    lastOrganizeRunFiles
  };
}

function buttonFor(text) {
  return screen.getByText(text).closest('button');
}

function phasePayloads() {
  return mockDispatch.mock.calls.filter(([a]) => a.type === 'ui/setPhase').map(([a]) => a.payload);
}

describe('DashboardView', () => {
  beforeEach(() => {
    mockDispatch.mockClear();
    mockNotification.showInfo.mockClear();
    mockFormatDisplayFileName.mockClear();
    capturedDropHandler = null;
    mockIsDragging = false;
    mockUndoRedoExecuting = false;
    setupState();
  });

  describe('hero', () => {
    test('renders greeting and both Import folder / Add files actions', () => {
      setupState({ organizedFiles: [{ newName: 'done.pdf' }] });
      render(<DashboardView />);

      expect(screen.getByText('Welcome back')).toBeInTheDocument();
      expect(buttonFor('Import folder')).not.toBeNull();
      expect(buttonFor('Add files')).not.toBeNull();
    });

    test('Add files navigates to discover then opens the real file picker via the bridge', () => {
      jest.useFakeTimers();
      const dispatchSpy = jest.spyOn(window, 'dispatchEvent');
      try {
        setupState({ currentPhase: 'welcome', organizedFiles: [{ newName: 'done.pdf' }] });
        render(<DashboardView />);

        fireEvent.click(buttonFor('Add files'));
        // Routes into the phased discover workspace...
        expect(mockDispatch).toHaveBeenCalledWith({ type: 'ui/setViewMode', payload: 'phased' });
        expect(mockDispatch).toHaveBeenCalledWith({ type: 'ui/setPhase', payload: 'discover' });
        // ...then fires the picker bridge once DiscoverPhase has had time to mount.
        jest.runOnlyPendingTimers();
        const events = dispatchSpy.mock.calls.map(([e]) => e.type);
        expect(events).toContain('app:select-files');
      } finally {
        dispatchSpy.mockRestore();
        jest.useRealTimers();
      }
    });

    test('Import folder navigates to discover then opens the real folder picker via the bridge', () => {
      jest.useFakeTimers();
      const dispatchSpy = jest.spyOn(window, 'dispatchEvent');
      try {
        setupState({ currentPhase: 'welcome', organizedFiles: [{ newName: 'done.pdf' }] });
        render(<DashboardView />);

        fireEvent.click(buttonFor('Import folder'));
        expect(mockDispatch).toHaveBeenCalledWith({ type: 'ui/setViewMode', payload: 'phased' });
        expect(mockDispatch).toHaveBeenCalledWith({ type: 'ui/setPhase', payload: 'discover' });
        jest.runOnlyPendingTimers();
        const events = dispatchSpy.mock.calls.map(([e]) => e.type);
        expect(events).toContain('app:select-folder');
      } finally {
        dispatchSpy.mockRestore();
        jest.useRealTimers();
      }
    });

    test('dropping files onto the dashboard forwards them to discover via the drop bridge', () => {
      jest.useFakeTimers();
      const dispatchSpy = jest.spyOn(window, 'dispatchEvent');
      try {
        setupState({ currentPhase: 'welcome' });
        render(<DashboardView />);

        expect(typeof capturedDropHandler).toBe('function');
        const dropped = [{ path: '/a/b.pdf', name: 'b.pdf', type: 'file' }];
        capturedDropHandler(dropped);

        expect(mockDispatch).toHaveBeenCalledWith({ type: 'ui/setPhase', payload: 'discover' });
        jest.runOnlyPendingTimers();
        const dropEvent = dispatchSpy.mock.calls
          .map(([e]) => e)
          .find((e) => e.type === 'app:drop-files');
        expect(dropEvent).toBeTruthy();
        expect(dropEvent.detail).toEqual(dropped);
      } finally {
        dispatchSpy.mockRestore();
        jest.useRealTimers();
      }
    });

    test('shows a drop-target ring while a drag is in progress', () => {
      mockIsDragging = true;
      setupState({ currentPhase: 'welcome' });
      render(<DashboardView />);

      const dropzone = screen.getByTestId('dashboard-dropzone');
      expect(dropzone.className).toMatch(/ring-2/);
    });

    test('an empty or non-array drop is ignored — no navigation, no bridge event', () => {
      jest.useFakeTimers();
      const dispatchSpy = jest.spyOn(window, 'dispatchEvent');
      try {
        setupState({ currentPhase: 'welcome' });
        render(<DashboardView />);

        expect(typeof capturedDropHandler).toBe('function');
        mockDispatch.mockClear();
        capturedDropHandler([]);
        capturedDropHandler(null);

        expect(mockDispatch).not.toHaveBeenCalled();
        jest.runOnlyPendingTimers();
        const events = dispatchSpy.mock.calls.map(([e]) => e.type);
        expect(events).not.toContain('app:drop-files');
      } finally {
        dispatchSpy.mockRestore();
        jest.useRealTimers();
      }
    });

    test('summary uses the onboarding phrasing when the pipeline is empty', () => {
      setupState({
        fileStats: { total: 0, ready: 0, failed: 0, pending: 0 },
        smartFolders: DEFAULT_FOLDERS
      });
      render(<DashboardView />);
      expect(
        screen.getByText('6 smart folders ready · add files to get started')
      ).toBeInTheDocument();
    });

    test('summary reflects pending and ready counts with consistent analysis wording', () => {
      setupState({
        fileStats: { total: 6, ready: 3, failed: 0, pending: 3 },
        smartFolders: DEFAULT_FOLDERS
      });
      render(<DashboardView />);
      expect(
        screen.getByText('6 smart folders ready · 3 awaiting analysis, 3 ready to organize')
      ).toBeInTheDocument();
    });

    test('summary is singular and reflects pending analysis when one file awaits', () => {
      setupState({
        fileStats: { total: 1, ready: 0, failed: 0, pending: 1 },
        smartFolders: [{ id: 'a', name: 'Financial' }]
      });
      render(<DashboardView />);
      expect(screen.getByText('1 smart folder ready · 1 awaiting analysis')).toBeInTheDocument();
    });

    test('summary does not count the Uncategorized catch-all as a smart folder (onboarding-ux-1)', () => {
      setupState({
        fileStats: { total: 0, ready: 0, failed: 0, pending: 0 },
        smartFolders: [
          { id: 'u', name: 'Uncategorized', category: 'uncategorized', isDefault: true },
          { id: 'a', name: 'Financial' }
        ]
      });
      render(<DashboardView />);
      expect(
        screen.getByText('1 smart folder ready · add files to get started')
      ).toBeInTheDocument();
    });
  });

  describe('adaptive status badge', () => {
    test('reads "All caught up" (success) once files were organized and nothing waits', () => {
      setupState({
        fileStats: { total: 0, ready: 0, failed: 0, pending: 0 },
        organizedFiles: [{ newName: 'done.pdf' }]
      });
      render(<DashboardView />);
      const badge = screen.getByText('All caught up').closest('[data-testid="status-badge"]');
      expect(badge).toHaveAttribute('data-variant', 'success');
    });

    test('an empty board reads "Ready for files", not "All caught up"', () => {
      setupState({ fileStats: { total: 0, ready: 0, failed: 0, pending: 0 }, organizedFiles: [] });
      render(<DashboardView />);
      const badge = screen.getByText('Ready for files').closest('[data-testid="status-badge"]');
      expect(badge).toHaveAttribute('data-variant', 'info');
      expect(screen.queryByText('All caught up')).not.toBeInTheDocument();
    });

    test('calls out pending analysis when files await', () => {
      setupState({ fileStats: { total: 4, ready: 0, failed: 0, pending: 4 } });
      render(<DashboardView />);
      expect(screen.getByText('4 awaiting analysis')).toBeInTheDocument();
    });

    test('calls out ready files when none are pending', () => {
      setupState({ fileStats: { total: 2, ready: 2, failed: 0, pending: 0 } });
      render(<DashboardView />);
      expect(screen.getByText('2 ready to organize')).toBeInTheDocument();
    });

    test('failures take priority and surface as an error-variant badge', () => {
      setupState({ fileStats: { total: 3, ready: 1, failed: 2, pending: 0 } });
      render(<DashboardView />);
      const badge = screen.getByText('2 need attention').closest('[data-testid="status-badge"]');
      expect(badge).toHaveAttribute('data-variant', 'error');
    });
  });

  describe('organization pipeline', () => {
    test('renders the three stage counts and how many files are not organized yet', () => {
      setupState({
        fileStats: { total: 5, ready: 2, failed: 0, pending: 3 },
        organizedFiles: [{ newName: 'a.pdf' }, { newName: 'b.pdf' }]
      });
      render(<DashboardView />);

      expect(screen.getByText('Awaiting analysis')).toBeInTheDocument();
      expect(screen.getByText('Ready to organize')).toBeInTheDocument();
      expect(screen.getByText('Organized')).toBeInTheDocument();
      // waiting = pending + ready
      expect(screen.getByText('5 files not organized yet')).toBeInTheDocument();
      expect(screen.getByText('3 to analyze')).toBeInTheDocument();
    });

    test('shows an "All clear" pipeline badge and no footer once everything is organized', () => {
      setupState({
        fileStats: { total: 0, ready: 0, failed: 0, pending: 0 },
        organizedFiles: [{ newName: 'done.pdf' }]
      });
      render(<DashboardView />);
      expect(screen.getByText('All clear')).toBeInTheDocument();
      expect(screen.queryByText('Nothing waiting')).not.toBeInTheDocument();
      expect(screen.queryByText(/failed/)).not.toBeInTheDocument();
    });

    test('an empty board explains the steps instead of declaring itself clear', () => {
      setupState({ fileStats: { total: 0, ready: 0, failed: 0, pending: 0 }, organizedFiles: [] });
      render(<DashboardView />);
      expect(screen.queryByText('All clear')).not.toBeInTheDocument();
      expect(
        screen.getByText('Files you add move through these three steps, left to right.')
      ).toBeInTheDocument();
    });

    // Files waiting for the user are not work in progress, and the count is
    // said once: the hero chip and the stage, not a badge and a footer too.
    test('ready files read "ready to organize" once, never "in progress" or "in flight"', () => {
      setupState({ fileStats: { total: 273, ready: 273, failed: 0, pending: 0 } });
      render(<DashboardView />);
      expect(screen.getAllByText('273 ready to organize')).toHaveLength(1);
      expect(screen.queryByText(/not organized yet/)).not.toBeInTheDocument();
      expect(screen.queryByText(/to review/)).not.toBeInTheDocument();
      expect(screen.queryByText(/in progress|in flight/)).not.toBeInTheDocument();
    });

    test('files awaiting analysis lead the badge', () => {
      setupState({ fileStats: { total: 6, ready: 2, failed: 0, pending: 4 } });
      render(<DashboardView />);
      expect(screen.getByText('4 to analyze')).toBeInTheDocument();
    });

    // The footer total is news only when files sit in both stages.
    test('with files in both stages the footer gives the total not organized', () => {
      setupState({ fileStats: { total: 3, ready: 2, failed: 0, pending: 1 } });
      render(<DashboardView />);
      expect(screen.getByText('3 files not organized yet')).toBeInTheDocument();
    });

    test('files the last run did not move are counted in the footer and lead to Organize', () => {
      setupState({
        currentPhase: 'welcome',
        fileStats: { total: 2, ready: 2, failed: 0, pending: 0 },
        lastOrganizeRun: {
          outcome: 'partial',
          count: 1,
          notMovedCount: 2,
          headline: 'Moved 1 file; 2 could not be moved',
          detail: 'Access denied.',
          finishedAt: 1
        }
      });
      render(<DashboardView />);

      const notMoved = screen.getByText('2 not moved').closest('button');
      expect(notMoved).not.toBeNull();
      fireEvent.click(notMoved);
      expect(phasePayloads().at(-1)).toBe('organize');
    });

    test('no "not moved" control after a run that moved everything', () => {
      setupState({
        lastOrganizeRun: {
          outcome: 'moved',
          count: 2,
          headline: 'Moved 2 files',
          detail: '',
          finishedAt: Date.now()
        }
      });
      render(<DashboardView />);
      expect(screen.queryByText(/not moved$/)).not.toBeInTheDocument();
    });

    test('the footer Failed chip opens Discover, where the alert says to retry them', () => {
      setupState({
        currentPhase: 'welcome',
        fileStats: { total: 3, ready: 1, failed: 2, pending: 0 }
      });
      render(<DashboardView />);

      expect(screen.getByRole('alert')).toHaveTextContent('2');
      expect(screen.getByRole('alert')).toHaveTextContent('Retry them in Discover');
      const failedChip = screen.getByText('2 failed').closest('button');
      expect(failedChip).not.toBeNull();
      fireEvent.click(failedChip);
      expect(phasePayloads()).toEqual(['discover']);
      expect(mockNotification.showInfo).not.toHaveBeenCalled();
    });

    test('from Organize the Failed chip goes back to Discover', () => {
      setupState({
        currentPhase: 'organize',
        fileStats: { total: 3, ready: 1, failed: 2, pending: 0 }
      });
      render(<DashboardView />);

      fireEvent.click(screen.getByText('2 failed').closest('button'));
      expect(phasePayloads()).toEqual(['discover']);
    });

    test('no Failed indicator and no alert render when nothing failed', () => {
      setupState({ fileStats: { total: 3, ready: 3, failed: 0, pending: 0 } });
      render(<DashboardView />);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.queryByText(/failed/)).not.toBeInTheDocument();
    });

    test('the failed alert uses singular wording for a single failure', () => {
      setupState({ fileStats: { total: 2, ready: 1, failed: 1, pending: 0 } });
      render(<DashboardView />);
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('1 file');
      expect(alert).toHaveTextContent('Retry it in Discover');
    });
  });

  // files.lastOrganizeRun: how the last organize run ended. The Dashboard shows
  // it only when the run left files where they were.
  describe('last organize run', () => {
    const finishedAt = new Date(2026, 10, 12, 9, 30).getTime();
    const partialRun = {
      outcome: 'partial',
      count: 3,
      headline: 'Moved 3 files; 2 could not be moved',
      detail: 'EACCES: permission denied',
      finishedAt,
      resumesAtLaunch: false
    };
    const banner = () => screen.queryByTestId('organize-summary-banner');

    test('a run that left files unmoved is shown with its time and a way back to Organize', () => {
      setupState({ organizedFiles: [{ newName: 'a.pdf' }], lastOrganizeRun: partialRun });
      render(<DashboardView />);

      expect(banner()).toHaveAttribute('data-outcome', 'partial');
      expect(screen.getByText('Moved 3 files; 2 could not be moved')).toBeInTheDocument();
      expect(screen.getByText('EACCES: permission denied')).toBeInTheDocument();
      expect(
        screen.getByText(`Last organize run · ${formatDateTime(finishedAt)}`)
      ).toBeInTheDocument();

      fireEvent.click(buttonFor('Review in Organize'));
      expect(phasePayloads().at(-1)).toBe('organize');
    });

    test('the status pill and the hero line stop saying everything is organized', () => {
      setupState({ organizedFiles: [{ newName: 'a.pdf' }], lastOrganizeRun: partialRun });
      render(<DashboardView />);

      const badge = screen
        .getByText('Last run left files unmoved')
        .closest('[data-testid="status-badge"]');
      expect(badge).toHaveAttribute('data-variant', 'warning');
      expect(screen.queryByText('All caught up')).not.toBeInTheDocument();
      expect(
        screen.getByText('6 smart folders ready · the last organize run left files unmoved')
      ).toBeInTheDocument();
    });

    test('a run that moved nothing does not read as an empty first run', () => {
      setupState({
        lastOrganizeRun: {
          ...partialRun,
          outcome: 'none',
          count: 0,
          headline: 'No files were moved'
        }
      });
      render(<DashboardView />);

      expect(
        screen.getByText('6 smart folders ready · the last organize run left files unmoved')
      ).toBeInTheDocument();
      // It finished before this screen opened, so it is read politely, not as an alert.
      expect(banner()).toHaveAttribute('role', 'status');
      expect(banner()).toHaveAttribute('aria-live', 'polite');
    });

    test('a run that finishes while the Dashboard is open is announced as an alert', () => {
      setupState({});
      const { rerender } = render(<DashboardView />);
      expect(banner()).not.toBeInTheDocument();

      setupState({
        lastOrganizeRun: {
          ...partialRun,
          outcome: 'none',
          count: 0,
          headline: 'No files were moved',
          finishedAt: Date.now()
        }
      });
      rerender(<DashboardView />);

      expect(banner()).toHaveAttribute('role', 'alert');
    });

    test('files still in the queue stay in the hero line; the banner carries the run', () => {
      setupState({
        fileStats: { total: 2, ready: 2, failed: 0, pending: 0 },
        lastOrganizeRun: partialRun
      });
      render(<DashboardView />);

      expect(screen.getByText('6 smart folders ready · 2 ready to organize')).toBeInTheDocument();
      expect(screen.getByText('Last run left files unmoved')).toBeInTheDocument();
      expect(banner()).toBeInTheDocument();
    });

    test('analysis failures still lead the status pill, and both problems are listed', () => {
      setupState({
        fileStats: { total: 1, ready: 0, failed: 1, pending: 0 },
        lastOrganizeRun: partialRun
      });
      render(<DashboardView />);

      expect(screen.getByText('1 need attention')).toBeInTheDocument();
      expect(screen.queryByText('Last run left files unmoved')).not.toBeInTheDocument();
      expect(banner()).toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent("1 file couldn't be analyzed");
    });

    test('once the files that were not moved leave the queue, the banner says where they are', () => {
      const run = {
        ...partialRun,
        detail: 'Access denied. Files that were not moved are still listed.'
      };
      const runFiles = [
        {
          name: 'a.csv',
          originalPath: '/in/a.csv',
          finalPath: null,
          outcome: 'failed',
          reason: 'x'
        }
      ];
      setupState({ lastOrganizeRun: run, lastOrganizeRunFiles: runFiles, queue: [] });
      const { unmount } = render(<DashboardView />);
      expect(
        screen.getByText(
          'Access denied. The files that were not moved are no longer in the queue. They are still in their original folders.'
        )
      ).toBeInTheDocument();
      unmount();

      setupState({
        lastOrganizeRun: run,
        lastOrganizeRunFiles: runFiles,
        queue: [{ path: '/in/a.csv' }]
      });
      render(<DashboardView />);
      expect(screen.getByText(run.detail)).toBeInTheDocument();
    });

    test('a run with no known finish time is labelled without one', () => {
      setupState({ lastOrganizeRun: { ...partialRun, finishedAt: null } });
      render(<DashboardView />);

      expect(screen.getByText('Last organize run')).toBeInTheDocument();
    });

    test('dismissing it clears the stored summary', () => {
      setupState({ lastOrganizeRun: partialRun });
      render(<DashboardView />);

      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
      expect(mockDispatch).toHaveBeenCalledWith({
        type: 'files/setLastOrganizeRun',
        payload: null
      });
    });

    test('a run that moved everything is not repeated here', () => {
      setupState({
        organizedFiles: [{ newName: 'a.pdf' }],
        lastOrganizeRun: {
          outcome: 'moved',
          count: 1,
          headline: 'Moved 1 file',
          detail: '',
          finishedAt: Date.now()
        }
      });
      render(<DashboardView />);

      expect(banner()).not.toBeInTheDocument();
      expect(screen.getByText('All caught up')).toBeInTheDocument();
      expect(screen.getByText('6 smart folders ready · all files organized')).toBeInTheDocument();
    });

    test('nothing is shown when no run is stored', () => {
      setupState({ organizedFiles: [{ newName: 'a.pdf' }] });
      render(<DashboardView />);

      expect(banner()).not.toBeInTheDocument();
    });
  });

  // A file whose destination already held an identical copy is removed, not
  // moved. It is in the organized history but is not an organized file.
  describe('duplicates that were removed instead of moved', () => {
    const organizedStage = () =>
      screen.getAllByText('Organized').find((el) => el.closest('[class*="group/stage"]'));

    test('are not counted in the Organized stage', () => {
      setupState({
        organizedFiles: [{ newName: 'copy.pdf', duplicateRemoval: 'trashed' }]
      });
      render(<DashboardView />);

      // A stage with a count is a button that opens Organize; an empty one is not.
      expect(organizedStage().closest('button')).toBeNull();
    });

    test('a moved file beside them still opens Organize from the stage', () => {
      setupState({
        organizedFiles: [{ newName: 'a.pdf' }, { newName: 'copy.pdf', duplicateRemoval: 'trashed' }]
      });
      render(<DashboardView />);

      fireEvent.click(organizedStage().closest('button'));
      expect(phasePayloads().at(-1)).toBe('organize');
    });
  });

  describe('recent activity', () => {
    test('empty rail Add files to start navigates to discover then opens the real file picker', () => {
      jest.useFakeTimers();
      const dispatchSpy = jest.spyOn(window, 'dispatchEvent');
      try {
        setupState({ currentPhase: 'welcome', organizedFiles: [] });
        render(<DashboardView />);

        expect(screen.getByTestId('empty-state')).toBeInTheDocument();
        expect(screen.queryByText('View all results')).not.toBeInTheDocument();

        fireEvent.click(buttonFor('Add files to start'));
        expect(mockDispatch).toHaveBeenCalledWith({ type: 'ui/setPhase', payload: 'discover' });
        // The label promises adding files, so it must reach the real picker — not
        // dump the user on a blank discover screen.
        jest.runOnlyPendingTimers();
        const events = dispatchSpy.mock.calls.map(([e]) => e.type);
        expect(events).toContain('app:select-files');
      } finally {
        dispatchSpy.mockRestore();
        jest.useRealTimers();
      }
    });

    test('shows a pipeline queue preview when files are in flight but nothing is organized yet', () => {
      setupState({
        currentPhase: 'welcome',
        organizedFiles: [],
        filesWithAnalysis: [
          { path: '/a/pending.pdf', name: 'pending.pdf' },
          { path: '/a/ready.pdf', name: 'ready.pdf', analysis: { category: 'Work' } }
        ],
        fileStats: { total: 2, ready: 1, failed: 0, pending: 1 }
      });
      render(<DashboardView />);

      expect(screen.queryByTestId('empty-state')).not.toBeInTheDocument();
      expect(screen.getByText('pending.pdf')).toBeInTheDocument();
      expect(screen.getByText('ready.pdf')).toBeInTheDocument();
      expect(screen.getByText('Review ready files')).toBeInTheDocument();
    });

    test('queue preview routes to discover when nothing is ready yet', () => {
      setupState({
        currentPhase: 'welcome',
        organizedFiles: [],
        filesWithAnalysis: [{ path: '/a/pending.pdf', name: 'pending.pdf' }],
        fileStats: { total: 1, ready: 0, failed: 0, pending: 1 }
      });
      render(<DashboardView />);

      fireEvent.click(buttonFor('View in Discover'));
      expect(mockDispatch).toHaveBeenCalledWith({ type: 'ui/setPhase', payload: 'discover' });
    });

    test('lists recent files newest-first, redaction-aware, with View all routing to organize', () => {
      setupState({
        currentPhase: 'welcome',
        organizedFiles: [
          { newName: 'one.pdf' },
          { newName: 'two.pdf' },
          { newName: 'three.pdf' },
          { newName: 'four.pdf' },
          { newName: 'five.pdf' }
        ],
        // Organize opens from Discover only with an analyzed file (the rule
        // the phase tabs follow); the blocked case is covered below.
        fileStats: { total: 1, ready: 1, failed: 0, pending: 0 },
        redactPaths: true
      });
      render(<DashboardView />);

      expect(screen.getByText('five.pdf')).toBeInTheDocument();
      expect(screen.getByText('two.pdf')).toBeInTheDocument();
      expect(screen.queryByText('one.pdf')).not.toBeInTheDocument();
      expect(mockFormatDisplayFileName).toHaveBeenCalledWith('five.pdf', { redact: true });

      fireEvent.click(buttonFor('View all results'));
      expect(mockDispatch).toHaveBeenCalledWith({ type: 'ui/setPhase', payload: 'organize' });
    });

    test('recent entries fall back to originalName, then Unknown, when newName is absent', () => {
      setupState({
        currentPhase: 'welcome',
        organizedFiles: [{ originalName: 'scan.pdf' }, {}]
      });
      render(<DashboardView />);

      // newest-first: the nameless entry resolves to "Unknown", the prior to its originalName.
      expect(screen.getByText('scan.pdf')).toBeInTheDocument();
      expect(screen.getByText('Unknown')).toBeInTheDocument();
      expect(mockFormatDisplayFileName).toHaveBeenCalledWith('scan.pdf', { redact: false });
      expect(mockFormatDisplayFileName).toHaveBeenCalledWith('Unknown', { redact: false });
    });

    // A removed duplicate was not moved, so it does not get the moved mark.
    test('a removed duplicate is marked as one, a moved file is not', () => {
      setupState({
        organizedFiles: [
          { newName: 'moved.csv' },
          { newName: 'a.csv', duplicateRemoval: 'trashed' }
        ]
      });
      render(<DashboardView />);

      expect(screen.getAllByText('Duplicate removed')).toHaveLength(1);
      const duplicateRow = screen.getByText('a.csv').parentElement;
      expect(duplicateRow).toHaveTextContent('Duplicate removed');
      expect(duplicateRow).toHaveAttribute('data-outcome', 'duplicate');
      expect(screen.getByText('moved.csv').parentElement).toHaveAttribute('data-outcome', 'moved');
    });
  });

  describe('quick actions and routing semantics', () => {
    // "Add files" is the hero's primary action; a second tile for it made
    // three ways to add files on one screen.
    test('renders the quick actions without repeating the hero Add files', () => {
      render(<DashboardView />);
      expect(screen.queryByText('Add & analyze files')).not.toBeInTheDocument();
      expect(screen.getByText('Review & organize')).toBeInTheDocument();
      expect(screen.getByText('Manage smart folders')).toBeInTheDocument();
    });

    test('a legal transition navigates directly without the discover detour', () => {
      setupState({ currentPhase: 'welcome' });
      render(<DashboardView />);

      fireEvent.click(buttonFor('Manage smart folders'));
      expect(phasePayloads()).toEqual(['setup']);
    });

    test('deep-linking out of the dashboard leaves a "came from dashboard" breadcrumb', () => {
      setupState({ currentPhase: 'welcome' });
      render(<DashboardView />);

      fireEvent.click(buttonFor('Manage smart folders'));
      // Flips to the phased surface AND records the origin so the nav can offer
      // a one-click way back — in that order (setViewMode clears the flag).
      const types = mockDispatch.mock.calls.map(([action]) => action.type);
      expect(types.indexOf('ui/setViewMode')).toBeLessThan(
        types.indexOf('ui/setCameFromDashboard')
      );
      expect(mockDispatch).toHaveBeenCalledWith({
        type: 'ui/setCameFromDashboard',
        payload: true
      });
    });

    test('a step the graph does not offer detours through the discover hub', () => {
      // Welcome -> Organize is not one move; Welcome -> Discover -> Organize is,
      // and each hop passes its check (a destination, then an analyzed file).
      setupState({
        currentPhase: 'welcome',
        fileStats: { total: 1, ready: 1, failed: 0, pending: 0 }
      });
      render(<DashboardView />);

      fireEvent.click(buttonFor('Review & organize'));
      expect(phasePayloads()).toEqual(['discover', 'organize']);
      expect(mockNotification.showInfo).not.toHaveBeenCalled();
    });

    test('the detour never skips a prerequisite: with nothing analyzed it stops at Discover and says why', () => {
      setupState({
        currentPhase: 'welcome',
        fileStats: { total: 1, ready: 0, failed: 0, pending: 1 }
      });
      render(<DashboardView />);

      fireEvent.click(buttonFor('Review & organize'));
      expect(phasePayloads()).toEqual(['discover']);
      expect(mockNotification.showInfo).toHaveBeenCalledWith(
        'Analyze at least one file first.',
        5200
      );
    });

    test('from Discover itself, Organize stays closed until a file is analyzed', () => {
      setupState({
        currentPhase: 'discover',
        fileStats: { total: 1, ready: 0, failed: 0, pending: 1 }
      });
      render(<DashboardView />);

      fireEvent.click(buttonFor('Review & organize'));
      // Leaves the dashboard onto the step the user is on, with the reason.
      expect(mockDispatch).toHaveBeenCalledWith({ type: 'ui/setViewMode', payload: 'phased' });
      expect(phasePayloads()).toEqual([]);
      expect(mockNotification.showInfo).toHaveBeenCalledWith(
        'Analyze at least one file first.',
        5200
      );
    });

    test('when every file failed, Review & organize stops at Discover with the retry reason', () => {
      setupState({
        currentPhase: 'welcome',
        fileStats: { total: 2, ready: 0, failed: 2, pending: 0 }
      });
      render(<DashboardView />);

      fireEvent.click(buttonFor('Review & organize'));
      expect(phasePayloads()).toEqual(['discover']);
      expect(mockNotification.showInfo).toHaveBeenCalledWith(
        'All files failed analysis. Retry them, or clear the queue and try again.',
        5200
      );
    });

    test('going back is always open: Results to Organize needs nothing analyzed', () => {
      setupState({ currentPhase: 'complete' });
      render(<DashboardView />);

      fireEvent.click(buttonFor('Review & organize'));
      expect(phasePayloads()).toEqual(['organize']);
      expect(mockNotification.showInfo).not.toHaveBeenCalled();
    });

    test('routing to discover itself never double-dispatches', () => {
      jest.useFakeTimers();
      try {
        setupState({ currentPhase: 'welcome' });
        render(<DashboardView />);

        // "Add files" routes to discover in one move; it must not also take
        // the hub detour (no ['discover','discover']).
        fireEvent.click(buttonFor('Add files'));
        expect(phasePayloads()).toEqual(['discover']);
      } finally {
        jest.runOnlyPendingTimers();
        jest.useRealTimers();
      }
    });

    test('Add files opens the real file picker; on the current phase it only switches the view mode', () => {
      jest.useFakeTimers();
      const dispatchSpy = jest.spyOn(window, 'dispatchEvent');
      try {
        setupState({ currentPhase: 'discover' });
        render(<DashboardView />);

        fireEvent.click(buttonFor('Add files'));
        // Already on discover, so no redundant setPhase — only the view-mode flip.
        expect(mockDispatch).toHaveBeenCalledWith({ type: 'ui/setViewMode', payload: 'phased' });
        expect(phasePayloads()).toEqual([]);
        // "Add files" promises a picker, so the bridge fires.
        jest.runOnlyPendingTimers();
        const events = dispatchSpy.mock.calls.map(([e]) => e.type);
        expect(events).toContain('app:select-files');
      } finally {
        dispatchSpy.mockRestore();
        jest.useRealTimers();
      }
    });
  });

  describe('returning user: organized history, empty queue', () => {
    // The 24h state expiry resets the phase to Welcome and clears the queue
    // but keeps the organized history.
    const history = [{ newName: 'a.pdf' }, { newName: 'b.pdf' }];

    test.each(['welcome', 'setup', 'discover'])(
      'from %s, View all results, the Organized stage and Review & organize open Organize',
      (phase) => {
        for (const open of [
          () => fireEvent.click(buttonFor('View all results')),
          () => fireEvent.click(buttonFor('Review & organize')),
          () =>
            fireEvent.click(
              screen
                .getAllByText('Organized')
                .map((el) => el.closest('button'))
                .find(Boolean)
            )
        ]) {
          mockDispatch.mockClear();
          mockNotification.showInfo.mockClear();
          setupState({ currentPhase: phase, organizedFiles: history });
          const { unmount } = render(<DashboardView />);
          open();
          expect(phasePayloads()[phasePayloads().length - 1]).toBe('organize');
          expect(mockNotification.showInfo).not.toHaveBeenCalled();
          unmount();
        }
      }
    );

    test('a first run with nothing analyzed or organized keeps its guidance', () => {
      setupState({ currentPhase: 'welcome' });
      render(<DashboardView />);

      fireEvent.click(buttonFor('Review & organize'));
      expect(phasePayloads()).toEqual(['discover']);
      expect(mockNotification.showInfo).toHaveBeenCalledWith(
        'Analyze at least one file first.',
        5200
      );
    });
  });

  describe('navigation pause', () => {
    const PAUSED = 'Navigation is paused until the current operation finishes.';

    // The analysis run lives in AnalysisRunProvider above the phases and
    // keeps going across phase moves, so a running analysis does not pause
    // the links (nor the tabs).
    test('links still open a step while analysis runs, like the tabs', () => {
      setupState({
        currentPhase: 'discover',
        fileStats: { total: 5, ready: 1, failed: 0, pending: 4 },
        isAnalyzing: true,
        analysisProgress: { current: 1, total: 5 }
      });
      render(<DashboardView />);

      fireEvent.click(buttonFor('Review & organize'));
      expect(phasePayloads()).toEqual(['organize']);
      expect(mockNotification.showInfo).not.toHaveBeenCalledWith(PAUSED, 5200);
    });

    test.each([
      ['a file move', { isOrganizing: true }],
      ['loading', { isLoading: true }]
    ])('links pause while %s runs, like the tabs', (_label, busy) => {
      setupState({
        currentPhase: 'discover',
        fileStats: { total: 5, ready: 1, failed: 0, pending: 4 },
        ...busy
      });
      render(<DashboardView />);

      fireEvent.click(buttonFor('Review & organize'));
      expect(phasePayloads()).toEqual([]);
      // Stays on the dashboard: nothing changed under it.
      expect(mockDispatch).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: 'ui/setViewMode' })
      );
      expect(mockNotification.showInfo).toHaveBeenCalledWith(PAUSED, 5200);
    });

    test('links pause while undo/redo moves files', () => {
      mockUndoRedoExecuting = true;
      setupState({ currentPhase: 'organize' });
      render(<DashboardView />);

      fireEvent.click(buttonFor('Manage smart folders'));
      expect(phasePayloads()).toEqual([]);
      expect(mockNotification.showInfo).toHaveBeenCalledWith(PAUSED, 5200);
    });
  });

  describe('smart folders', () => {
    test('renders smart folder chips and Manage routes to setup', () => {
      setupState({ currentPhase: 'welcome', smartFolders: DEFAULT_FOLDERS });
      render(<DashboardView />);

      expect(screen.getByText('Financial')).toBeInTheDocument();
      expect(screen.getByText('Work')).toBeInTheDocument();
      fireEvent.click(buttonFor('Manage'));
      expect(mockDispatch).toHaveBeenCalledWith({ type: 'ui/setPhase', payload: 'setup' });
    });

    test('the Uncategorized catch-all is not listed as a smart folder', () => {
      setupState({
        currentPhase: 'welcome',
        smartFolders: [
          { id: 'u', name: 'Uncategorized', category: 'uncategorized', isDefault: true },
          { id: 'c', name: 'Client proposals' }
        ]
      });
      render(<DashboardView />);
      expect(screen.getByText('Client proposals')).toBeInTheDocument();
      expect(screen.queryByText('Uncategorized')).not.toBeInTheDocument();
    });
  });

  describe('section headings', () => {
    test('section labels are real h2 headings under the hero h1 (U-T8)', () => {
      setupState({ organizedFiles: [{ newName: 'done.pdf' }] });
      render(<DashboardView />);

      for (const name of [
        'Organization pipeline',
        'Smart folders',
        'Recent activity',
        'Quick actions'
      ]) {
        expect(screen.getByRole('heading', { level: 2, name })).toBeInTheDocument();
      }
      // Outline sanity: the first heading in DOM order stays the hero h1, so
      // the new h2s cannot introduce an axe heading-order skip.
      const headings = screen.getAllByRole('heading');
      expect(headings[0].tagName).toBe('H1');
    });
  });

  describe('ambient cards', () => {
    test('shows AnalysisProgress only while analysis is in flight', () => {
      setupState({ isAnalyzing: true, analysisProgress: { current: 1, total: 4 } });
      const { rerender } = render(<DashboardView />);
      expect(screen.getByTestId('analysis-progress')).toBeInTheDocument();

      setupState({ isAnalyzing: false, analysisProgress: null });
      rerender(<DashboardView />);
      expect(screen.queryByTestId('analysis-progress')).not.toBeInTheDocument();
    });
  });
});
