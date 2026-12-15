/**
 * @jest-environment jsdom
 */
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../src/renderer/components/ui/Switch', () => ({
  __esModule: true,
  default: ({ checked, onChange }) => (
    <input
      data-testid="switch"
      aria-label="switch"
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange?.(e.target.checked)}
    />
  )
}));

jest.mock('../../src/renderer/components/ui/Input', () => ({
  __esModule: true,
  default: ({ value, onChange, ...props }) => <input value={value} onChange={onChange} {...props} />
}));

jest.mock('../../src/renderer/components/ui/Button', () => ({
  __esModule: true,
  default: ({ children, ...props }) => <button {...props}>{children}</button>
}));

jest.mock('../../src/renderer/components/ui/Card', () => ({
  __esModule: true,
  default: ({ children }) => <div data-testid="card">{children}</div>
}));

jest.mock('../../src/renderer/components/settings/SettingRow', () => ({
  __esModule: true,
  default: ({ children }) => <div data-testid="setting-row">{children}</div>
}));

jest.mock('../../src/renderer/components/ui/Typography', () => ({
  Heading: ({ children, as: Tag = 'h2' }) => <Tag>{children}</Tag>,
  Text: ({ children, className }) => <span className={className}>{children}</span>
}));

jest.mock('../../src/renderer/components/layout', () => ({
  PageHeader: ({ title, subtitle, children }) => (
    <div>
      <h1>{title}</h1>
      {subtitle ? <p>{subtitle}</p> : null}
      {children}
    </div>
  ),
  Stack: ({ children }) => <div>{children}</div>
}));

jest.mock('../../src/shared/logger', () => ({
  logger: { debug: jest.fn() },
  createLogger: jest.fn(() => ({ debug: jest.fn() }))
}));

import GraphRetrievalSection from '../../src/renderer/components/settings/GraphRetrievalSection';

const baseSettings = {
  graphExpansionEnabled: true,
  graphExpansionWeight: 0.2,
  graphExpansionMaxNeighbors: 120,
  chunkContextEnabled: true,
  chunkContextMaxNeighbors: 1
};

describe('GraphRetrievalSection', () => {
  afterEach(() => {
    delete window.electronAPI;
  });

  test('disables refresh when knowledge API missing', () => {
    window.electronAPI = {};
    render(<GraphRetrievalSection settings={baseSettings} setSettings={jest.fn()} />);

    const refreshButton = screen.getByRole('button', { name: /refresh/i });
    expect(refreshButton).toBeDisabled();
  });

  test('does not update state after unmount during refresh', async () => {
    let resolveStats;
    const statsPromise = new Promise((resolve) => {
      resolveStats = resolve;
    });

    window.electronAPI = {
      knowledge: {
        getRelationshipStats: jest.fn(() => statsPromise)
      }
    };

    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { unmount } = render(
      <GraphRetrievalSection settings={baseSettings} setSettings={jest.fn()} />
    );

    const refreshButton = screen.getByRole('button', { name: /refresh/i });
    fireEvent.click(refreshButton);

    unmount();
    await act(async () => {
      resolveStats({ success: true, edgeCount: 1, conceptCount: 2, docCount: 3 });
      await statsPromise;
    });

    const calls = consoleSpy.mock.calls.flat().join(' ');
    expect(calls).not.toMatch(/unmounted component/i);
    consoleSpy.mockRestore();
  });

  // U-007: the at-capacity state must use the app's theme-scoped warning token
  // (--color-stratosort-warning, redefined per data-theme), not a stock-Tailwind
  // amber with a dead `dark:` variant that tracks the OS scheme instead of the
  // app theme.
  test('at-capacity edge count uses the theme warning token, not raw amber', async () => {
    window.electronAPI = {
      knowledge: {
        getRelationshipStats: jest.fn(() =>
          Promise.resolve({ success: true, edgeCount: 2000, conceptCount: 5, docCount: 10 })
        )
      },
      // refreshStats Promise.alls embedding stats too; without this bridge the
      // whole refresh rejects and stats never render.
      embeddings: {
        getStats: jest.fn(() => Promise.resolve({ success: true, totalEmbeddings: 0 }))
      }
    };

    render(<GraphRetrievalSection settings={baseSettings} setSettings={jest.fn()} />);

    const refreshButton = screen.getByRole('button', { name: /refresh/i });
    await act(async () => {
      fireEvent.click(refreshButton);
    });

    const capacityText = await screen.findByText(/2000 edges \(at capacity\)/i);
    expect(capacityText).toHaveClass('text-stratosort-warning');
    expect(capacityText.className).not.toMatch(/amber|dark:/);
  });
});
