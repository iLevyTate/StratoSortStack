/**
 * @jest-environment jsdom
 */
/**
 * Undo history survives a restart in main (undo-actions.json), but main only
 * loads it once coordinated startup has initialized ServiceIntegration. The
 * provider used to sync at mount, ~2 s after the window opened and well
 * before that: main answered with an empty history, the provider cleared its
 * stack AND deleted the localStorage backup, and nothing re-synced until the
 * next recorded action. After every restart Undo was greyed out.
 */
import React from 'react';
import { render, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import filesReducer from '../../src/renderer/store/slices/filesSlice';
import analysisReducer from '../../src/renderer/store/slices/analysisSlice';
import { UndoRedoProvider } from '../../src/renderer/components/UndoRedoSystem';
import { NotificationProvider } from '../../src/renderer/contexts/NotificationContext';
import { _resetServicesReadyForTests } from '../../src/renderer/utils/servicesReady';

const BACKUP_KEY = 'stratosort_undo_stack';
// What main's handler answers before the undo service is attached.
const NOT_READY_STATE = { stack: [], pointer: -1, canUndo: false, canRedo: false };

function renderProvider() {
  const store = configureStore({ reducer: { files: filesReducer, analysis: analysisReducer } });
  return render(
    <Provider store={store}>
      <NotificationProvider>
        <UndoRedoProvider>
          <div />
        </UndoRedoProvider>
      </NotificationProvider>
    </Provider>
  );
}

describe('UndoRedoProvider at startup', () => {
  /** @type {(value: any) => void} */
  let finishStartup;

  beforeEach(() => {
    _resetServicesReadyForTests();
    localStorage.clear();
    localStorage.setItem(BACKUP_KEY, JSON.stringify({ stack: [], pointer: -1 }));
    window.electronAPI = {
      system: {
        waitForServices: jest.fn(
          () =>
            new Promise((resolve) => {
              finishStartup = resolve;
            })
        )
      },
      undoRedo: {
        getState: jest.fn(async () => NOT_READY_STATE),
        onStateChanged: jest.fn(() => () => {})
      },
      events: { sendError: jest.fn() }
    };
  });

  afterEach(() => {
    delete window.electronAPI;
  });

  test('does not read undo state, or drop the backup, before startup is done', async () => {
    renderProvider();
    await act(async () => {});

    expect(window.electronAPI.undoRedo.getState).not.toHaveBeenCalled();
    expect(localStorage.getItem(BACKUP_KEY)).not.toBeNull();
  });

  test('reads undo state from main once startup is done', async () => {
    renderProvider();
    await act(async () => {
      finishStartup({ success: true, state: 'ready' });
    });

    expect(window.electronAPI.undoRedo.getState).toHaveBeenCalledTimes(1);
  });

  test('after a failed startup it keeps the localStorage backup instead', async () => {
    renderProvider();
    await act(async () => {
      finishStartup({ success: true, state: 'failed' });
    });

    expect(window.electronAPI.undoRedo.getState).not.toHaveBeenCalled();
    expect(localStorage.getItem(BACKUP_KEY)).not.toBeNull();
  });
});
