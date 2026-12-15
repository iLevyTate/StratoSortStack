/**
 * @jest-environment jsdom
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import Collapsible from '../../src/renderer/components/ui/Collapsible';

jest.mock('../../src/renderer/components/ui/Typography', () => ({
  Heading: ({ children, ...props }) => <h3 {...props}>{children}</h3>,
  Text: ({ children, ...props }) => <div {...props}>{children}</div>
}));

describe('Collapsible', () => {
  // One control per section: the heading's button, with the chevron inside it.
  test('the header button is the only toggle and opens and closes the section', () => {
    render(
      <Collapsible title="Test section" persistKey={null} defaultOpen={false}>
        <p>Hidden body</p>
      </Collapsible>
    );

    expect(screen.queryByText('Hidden body')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button')).toHaveLength(1);

    const header = screen.getByRole('button', { name: 'Test section' });
    expect(header.closest('h3')).not.toBeNull();
    fireEvent.click(header);
    expect(header).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Hidden body')).toBeInTheDocument();

    fireEvent.click(header);
    expect(header).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Hidden body')).not.toBeInTheDocument();
  });

  test('title region toggles section when header is clicked (UX audit: expand affordance)', () => {
    render(
      <Collapsible title="AI bit" persistKey={null} defaultOpen={false}>
        <p>Body content</p>
      </Collapsible>
    );

    const headingBtn = screen.getByRole('button', { name: 'AI bit' });
    fireEvent.click(headingBtn);
    expect(screen.getByText('Body content')).toBeInTheDocument();
  });

  test('rich titles provide the visible heading as the accessible name', () => {
    render(
      <Collapsible
        title={
          <span>
            AI <strong>Provider</strong>
          </span>
        }
        defaultOpen={false}
      >
        <p>Provider settings</p>
      </Collapsible>
    );

    const headingBtn = screen.getByRole('button', { name: 'AI Provider' });
    expect(headingBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(headingBtn);
    expect(headingBtn).toHaveAccessibleName('AI Provider');
    expect(headingBtn).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('region', { name: 'AI Provider' })).toContainElement(
      screen.getByText('Provider settings')
    );
  });

  test('a closed section shows its preview when given one, and no filler line otherwise', () => {
    const { rerender } = render(
      <Collapsible title="Advanced settings" persistKey={null} defaultOpen={false}>
        <p>Settings body</p>
      </Collapsible>
    );
    expect(screen.queryByText(/Expand this section/)).not.toBeInTheDocument();

    rerender(
      <Collapsible
        title="Advanced settings"
        persistKey={null}
        defaultOpen={false}
        collapsedPreview="3 rules"
      >
        <p>Settings body</p>
      </Collapsible>
    );
    expect(screen.getByText('3 rules')).toBeInTheDocument();
    expect(screen.queryByText('Settings body')).not.toBeInTheDocument();
  });
});
