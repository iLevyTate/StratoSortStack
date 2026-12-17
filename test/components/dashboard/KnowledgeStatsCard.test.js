/**
 * @jest-environment jsdom
 */
import React from 'react';
import { act, render, screen } from '@testing-library/react';
import KnowledgeStatsCard from '../../../src/renderer/components/dashboard/KnowledgeStatsCard';
import { _resetServicesReadyForTests } from '../../../src/renderer/utils/servicesReady';

// formatBytes(5.5 * 1024 * 1024 * 1024) → "5.50 GB"
// (value=5.5, precision=2 because value<10, output `${5.5.toFixed(2)} GB`)

// Resolve the mocked IPC calls (startup wait, then stats) inside React's act
// boundary.
async function renderWithStats() {
  await act(async () => {
    render(<KnowledgeStatsCard />);
  });
}

describe('KnowledgeStatsCard', () => {
  beforeEach(() => {
    _resetServicesReadyForTests();
    window.electronAPI = {
      system: {
        waitForServices: jest.fn(async () => ({ success: true, state: 'ready' }))
      },
      analysisHistory: {
        getStatistics: jest.fn(async () => ({
          totalFiles: 1234,
          totalSize: 5.5 * 1024 * 1024 * 1024,
          categoriesCount: 12,
          oldestContentDate: '2016-03-02',
          newestContentDate: '2026-06-30',
          isEmpty: false
        }))
      }
    };
  });

  test('renders years covered, items, storage, and categories from statistics', async () => {
    await renderWithStats();
    expect(screen.getByText(/2016 to 2026/)).toBeTruthy();
    expect(screen.getByText(/10 years/i)).toBeTruthy();
    expect(screen.getByText('1,234')).toBeTruthy();
    // formatBytes uses value.toFixed(2) for values < 10 → "5.50 GB"
    expect(screen.getByText(/5\.50 GB/i)).toBeTruthy();
    expect(screen.getByText('12')).toBeTruthy();
  });

  test('renders an invitation state when history is empty', async () => {
    window.electronAPI.analysisHistory.getStatistics.mockResolvedValueOnce({
      totalFiles: 0,
      totalSize: 0,
      categoriesCount: 0,
      oldestContentDate: null,
      newestContentDate: null,
      isEmpty: true
    });
    await renderWithStats();
    expect(screen.getByText(/analyze files to build your knowledge layer/i)).toBeTruthy();
  });

  test('shows the UNAVAILABLE state when IPC degrades to a bare success envelope [F-164]', async () => {
    // wrapResponse fallback path: `{ success: true }` with no stats fields at
    // all. This used to render the "Analyze files…" invitation — a lie to a
    // user whose thousands of analyzed files just failed to load. Genuinely
    // empty stats always carry explicit isEmpty/totalFiles fields, so the
    // fieldless envelope is distinguishable and renders as unavailable. The
    // card only asks once startup is done, so the envelope is a real failure.
    window.electronAPI.analysisHistory.getStatistics.mockResolvedValue({ success: true });
    await renderWithStats();
    expect(screen.getByText(/knowledge stats unavailable/i)).toBeTruthy();
    expect(window.electronAPI.analysisHistory.getStatistics).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/analyze files to build your knowledge layer/i)).toBeNull();
    expect(screen.queryByText(/items preserved/i)).toBeNull();
  });

  test('a slow startup keeps "Loading…" and then shows the stats', async () => {
    // From a real log: the card asked 1.5 s after the window opened and the
    // history service was only attached 19.9 s in. The card's ~9 s retry ran
    // out first and "Knowledge stats unavailable" stayed up until the user
    // left the dashboard. Now it waits for startup before asking at all.
    /** @type {(value: any) => void} */
    let finishStartup = () => {};
    window.electronAPI.system.waitForServices.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishStartup = resolve;
        })
    );
    await renderWithStats();
    expect(screen.getByText('Loading…')).toBeTruthy();
    expect(window.electronAPI.analysisHistory.getStatistics).not.toHaveBeenCalled();

    await act(async () => {
      finishStartup({ success: true, state: 'ready' });
    });
    expect(screen.getByText('1,234')).toBeTruthy();
    expect(screen.queryByText(/knowledge stats unavailable/i)).toBeNull();
  });

  test('a failed startup shows unavailable without asking for stats', async () => {
    window.electronAPI.system.waitForServices.mockResolvedValueOnce({
      success: true,
      state: 'failed'
    });
    await renderWithStats();
    expect(screen.getByText(/knowledge stats unavailable/i)).toBeTruthy();
    expect(window.electronAPI.analysisHistory.getStatistics).not.toHaveBeenCalled();
  });

  test('a single year reads as that year, not a range', async () => {
    window.electronAPI.analysisHistory.getStatistics.mockResolvedValueOnce({
      totalFiles: 3,
      totalSize: 1024,
      categoriesCount: 1,
      oldestContentDate: '2026-01-01',
      newestContentDate: '2026-11-16',
      isEmpty: false
    });
    await renderWithStats();
    expect(screen.getByText('2026')).toBeTruthy();
    expect(screen.queryByText(/2026 to 2026/)).toBeNull();
  });

  test('shows the unavailable state instead of loading forever when the API returns nothing', async () => {
    window.electronAPI.analysisHistory.getStatistics.mockResolvedValueOnce(undefined);
    await renderWithStats();
    expect(screen.getByText(/knowledge stats unavailable/i)).toBeTruthy();
  });

  test('falls back to analyzed-at span when no content dates exist', async () => {
    window.electronAPI.analysisHistory.getStatistics.mockResolvedValueOnce({
      totalFiles: 10,
      totalSize: 1024,
      categoriesCount: 2,
      oldestContentDate: null,
      newestContentDate: null,
      // Midday UTC so the rendered year is the same in every local timezone.
      oldestAnalysis: '2025-01-01T12:00:00.000Z',
      newestAnalysis: '2026-07-01T12:00:00.000Z',
      isEmpty: false
    });
    await renderWithStats();
    expect(screen.getByText(/2025 to 2026/)).toBeTruthy();
  });
});
