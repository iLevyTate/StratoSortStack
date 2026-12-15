/**
 * @jest-environment jsdom
 */
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

let mockState;
const mockUseKeyboardShortcuts = jest.fn();

jest.mock('../../src/shared/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    trace: jest.fn()
  },
  createLogger: jest.fn(() => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    trace: jest.fn()
  }))
}));

jest.mock('../../src/renderer/store/hooks', () => ({
  useAppSelector: jest.fn((selector) => selector(mockState))
}));

jest.mock('../../src/renderer/hooks', () => ({
  useKeyboardShortcuts: jest.fn(() => mockUseKeyboardShortcuts())
}));

jest.mock('framer-motion', () => ({
  AnimatePresence: ({ children }) => <>{children}</>,
  motion: {
    div: ({ children, ...props }) => <div {...props}>{children}</div>
  },
  useReducedMotion: jest.fn(() => false)
}));

jest.mock('../../src/renderer/components/PhaseErrorBoundary', () => ({
  __esModule: true,
  default: ({ phaseName, children }) => (
    <div data-testid={`phase-boundary-${phaseName.toLowerCase()}`}>{children}</div>
  )
}));

jest.mock('../../src/renderer/components/ui/LoadingSkeleton', () => ({
  LazyLoadingSpinner: ({ message }) => <div>{message}</div>,
  ModalLoadingOverlay: ({ message }) => <div>{message}</div>
}));

// The analysis run's provider wraps every phase; its own behavior is covered
// by the AnalysisRunProvider tests.
jest.mock('../../src/renderer/phases/discover/AnalysisRunProvider', () => ({
  AnalysisRunProvider: ({ children }) => <div data-testid="analysis-run-provider">{children}</div>
}));

jest.mock('../../src/renderer/phases/WelcomePhase', () => ({
  __esModule: true,
  default: () => <div>WELCOME_PHASE</div>
}));
jest.mock('../../src/renderer/phases/SetupPhase', () => ({
  __esModule: true,
  default: () => <h1>SETUP_PHASE</h1>
}));
jest.mock('../../src/renderer/phases/DiscoverPhase', () => ({
  __esModule: true,
  default: () => <div>DISCOVER_PHASE</div>
}));
jest.mock('../../src/renderer/phases/OrganizePhase', () => ({
  __esModule: true,
  default: () => <div>ORGANIZE_PHASE</div>
}));
jest.mock('../../src/renderer/phases/CompletePhase', () => ({
  __esModule: true,
  default: () => <div>COMPLETE_PHASE</div>
}));
jest.mock('../../src/renderer/components/SettingsPanel', () => ({
  __esModule: true,
  default: () => <div>SETTINGS_PANEL</div>
}));

import PhaseRenderer from '../../src/renderer/components/PhaseRenderer';

describe('PhaseRenderer', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockState = {
      ui: {
        currentPhase: 'welcome',
        showSettings: false
      }
    };
  });

  test('renders the current phase inside the matching boundary', async () => {
    mockState.ui.currentPhase = 'discover';

    render(<PhaseRenderer />);

    expect(await screen.findByText('DISCOVER_PHASE')).toBeInTheDocument();
    expect(screen.getByTestId('phase-boundary-discover')).toBeInTheDocument();
    // Keyboard shortcuts are hoisted to App level so they stay active on the
    // dashboard surface (which replaces PhaseRenderer entirely).
    expect(mockUseKeyboardShortcuts).not.toHaveBeenCalled();
  });

  // Continue unmounts with its phase, which dropped focus to <body>: Tab then
  // restarted at the title bar. The new phase's heading takes focus instead.
  test('a phase change that lost focus moves it to the new phase heading', async () => {
    const { rerender } = render(
      <main id="main-content">
        <PhaseRenderer />
      </main>
    );
    await screen.findByText('WELCOME_PHASE');
    document.body.focus();

    mockState.ui.currentPhase = 'setup';
    rerender(
      <main id="main-content">
        <PhaseRenderer />
      </main>
    );

    const heading = await screen.findByRole('heading', { name: 'SETUP_PHASE' });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(heading).toHaveAttribute('tabindex', '-1');
  });

  test('a phase change leaves focus where the user put it', async () => {
    const { rerender } = render(
      <main id="main-content">
        <button type="button">Setup tab</button>
        <PhaseRenderer />
      </main>
    );
    await screen.findByText('WELCOME_PHASE');
    const tab = screen.getByRole('button', { name: 'Setup tab' });
    tab.focus();

    mockState.ui.currentPhase = 'setup';
    rerender(
      <main id="main-content">
        <button type="button">Setup tab</button>
        <PhaseRenderer />
      </main>
    );

    await screen.findByRole('heading', { name: 'SETUP_PHASE' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(tab).toHaveFocus();
  });

  test('falls back to welcome phase when phase key is unknown', async () => {
    mockState.ui.currentPhase = 'unexpected-phase';

    render(<PhaseRenderer />);

    expect(await screen.findByText('WELCOME_PHASE')).toBeInTheDocument();
    expect(screen.getByTestId('phase-boundary-welcome')).toBeInTheDocument();
  });

  test('does not mount the settings overlay (hoisted to App level)', async () => {
    // Regression guard: a second mount here would double the overlay when the
    // App-level mount is active. See App.viewMode.test.js for the positive
    // coverage on both surfaces.
    mockState.ui.currentPhase = 'setup';
    mockState.ui.showSettings = true;

    render(<PhaseRenderer />);

    expect(await screen.findByText('SETUP_PHASE')).toBeInTheDocument();
    expect(screen.queryByText('SETTINGS_PANEL')).not.toBeInTheDocument();
    expect(screen.queryByTestId('phase-boundary-settings')).not.toBeInTheDocument();
  });
});
