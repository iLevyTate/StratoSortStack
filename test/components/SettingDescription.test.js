/**
 * @jest-environment jsdom
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import SettingDescription, {
  splitLeadSentence
} from '../../src/renderer/components/settings/SettingDescription';

const ROUTING =
  'How a file chooses a destination. Hybrid lets the language model propose and vectors override when they are more sure.';

describe('splitLeadSentence', () => {
  test('splits a long description at the first sentence end', () => {
    expect(splitLeadSentence(ROUTING)).toEqual({
      lead: 'How a file chooses a destination.',
      rest: 'Hybrid lets the language model propose and vectors override when they are more sure.'
    });
  });

  test('keeps short descriptions whole, even with two sentences', () => {
    expect(splitLeadSentence('Organize new files. Runs while the app is open.')).toBeNull();
  });

  test('leaves a single long sentence alone', () => {
    expect(
      splitLeadSentence(
        'Automatically organize new files detected in your download folder while the app is running in the background'
      )
    ).toBeNull();
  });

  test('does not split after an abbreviation', () => {
    expect(
      splitLeadSentence(
        'Global guidance the AI applies to every file, e.g. Group invoices by vendor. Keep anything tax-related in Finance.'
      )
    ).toEqual({
      lead: 'Global guidance the AI applies to every file, e.g. Group invoices by vendor.',
      rest: 'Keep anything tax-related in Finance.'
    });
  });

  test('does not split at a file extension', () => {
    expect(
      splitLeadSentence(
        'Skips files that match these patterns, for example *.tmp and *.part downloads that are still being written to disk'
      )
    ).toBeNull();
  });

  test('ignores non-string descriptions', () => {
    expect(splitLeadSentence(<span>Rich. Text.</span>)).toBeNull();
    expect(splitLeadSentence(undefined)).toBeNull();
  });
});

describe('SettingDescription', () => {
  test('shows the first sentence and reveals the rest on demand', () => {
    render(<SettingDescription>{ROUTING}</SettingDescription>);
    expect(screen.getByText(/How a file chooses a destination\./)).toBeInTheDocument();
    expect(screen.queryByText(/Hybrid lets the language model/)).not.toBeInTheDocument();

    const toggle = screen.getByRole('button', { name: 'More' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);

    expect(screen.getByText(/Hybrid lets the language model/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Less' })).toHaveAttribute('aria-expanded', 'true');
  });

  test('renders short and rich descriptions as-is, with no toggle', () => {
    const { rerender } = render(<SettingDescription>Short help. Still short.</SettingDescription>);
    expect(screen.getByText('Short help. Still short.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();

    rerender(
      <SettingDescription>
        <strong>Bold.</strong> Then more.
      </SettingDescription>
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
