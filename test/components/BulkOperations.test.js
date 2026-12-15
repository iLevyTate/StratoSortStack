/**
 * @jest-environment jsdom
 *
 * The bulk bar's "Move selected" follows the same rule as the page's Move
 * button: while files already in their folder wait for a choice, it is off
 * and says why. It used to stay on, run the stale-file dialog, and clear the
 * selection before the move was refused.
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';

import BulkOperations from '../../src/renderer/components/organize/BulkOperations';

const renderBar = (props = {}) =>
  render(
    <BulkOperations
      total={3}
      selectedCount={2}
      onSelectAll={jest.fn()}
      onApproveSelected={jest.fn()}
      bulkEditMode={false}
      setBulkEditMode={jest.fn()}
      bulkCategory=""
      setBulkCategory={jest.fn()}
      onApplyBulkCategory={jest.fn()}
      {...props}
    />
  );

describe('BulkOperations', () => {
  test('"Move selected" runs the move when nothing blocks it', () => {
    const onApproveSelected = jest.fn();
    renderBar({ onApproveSelected });
    const move = screen.getByRole('button', { name: 'Move selected' });
    expect(move).toBeEnabled();
    fireEvent.click(move);
    expect(onApproveSelected).toHaveBeenCalledTimes(1);
  });

  test('"Move selected" is off and says why while a choice is pending', () => {
    const onApproveSelected = jest.fn();
    const reason = 'Choose what happens to the files already in their folder first.';
    renderBar({ onApproveSelected, approveDisabledReason: reason });
    const move = screen.getByRole('button', { name: 'Move selected' });
    expect(move).toBeDisabled();
    expect(move).toHaveAttribute('title', reason);
    fireEvent.click(move);
    expect(onApproveSelected).not.toHaveBeenCalled();
  });

  test('is off while a run is in progress', () => {
    renderBar({ isProcessing: true });
    expect(screen.getByRole('button', { name: 'Moving…' })).toBeDisabled();
  });
});
