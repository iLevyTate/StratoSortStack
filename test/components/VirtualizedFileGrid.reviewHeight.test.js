/**
 * @jest-environment jsdom
 *
 * A large batch gives every row one height, taken from a measured card. A card
 * that needs review is taller than the others, so its folder buttons were cut
 * off when the first file did not need review.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

const mockRowHeights = [];
jest.mock('react-window', () => ({
  List: ({ rowHeight }) => {
    mockRowHeights.push(rowHeight);
    return <div data-testid="list" />;
  }
}));

jest.mock('../../src/renderer/components/organize/ReadyFileItem', () => ({
  __esModule: true,
  default: ({ file, routing }) => <div data-testid={`card-${routing?.source}`}>{file.name}</div>
}));

jest.mock('../../src/renderer/components/ui/Typography', () => ({
  Heading: ({ children }) => <h2>{children}</h2>,
  Text: ({ children }) => <span>{children}</span>
}));

jest.mock('../../src/renderer/components/ErrorBoundary', () => ({
  ErrorBoundaryCore: ({ children }) => <>{children}</>
}));

import VirtualizedFileGrid from '../../src/renderer/components/organize/VirtualizedFileGrid';

const PLAIN_HEIGHT = 400;
const REVIEW_HEIGHT = 560;
const files = Array.from({ length: 300 }, (_, i) => ({
  path: `C:\\Inbox\\file-${i}.pdf`,
  name: `file-${i}.pdf`,
  analysis: { category: 'Docs' }
}));
const props = {
  files,
  selectedFiles: new Set(),
  toggleFileSelection: () => {},
  getFileWithEdits: (file) => file,
  editingFiles: {},
  findSmartFolderForCategory: () => null,
  getFileStateDisplay: () => ({ label: 'Ready', icon: null, color: '', spinning: false }),
  handleEditFile: () => {},
  smartFolders: [],
  defaultLocation: '',
  onViewDetails: () => {}
};
const allPlaced = () => ({ folder: null, source: 'engine', engine: null });
const oneHeld = (file) => ({
  folder: null,
  source: file.name === 'file-40.pdf' ? 'review' : 'engine',
  engine: null
});
const lastRowHeight = () => mockRowHeights[mockRowHeights.length - 1];

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
    const held = this.querySelector?.('[data-testid="card-review"]');
    return { width: 320, height: held ? REVIEW_HEIGHT : PLAIN_HEIGHT };
  });
});

beforeEach(() => {
  mockRowHeights.length = 0;
});

afterAll(() => {
  jest.restoreAllMocks();
  delete global.ResizeObserver;
});

test('rows fit a card that needs review, wherever it is in the list', () => {
  render(<VirtualizedFileGrid {...props} resolveDestination={oneHeld} />);
  expect(screen.getByTestId('list')).toBeInTheDocument();
  expect(lastRowHeight()).toBeGreaterThanOrEqual(REVIEW_HEIGHT);
});

test('rows grow when the ranking arrives after the first measurement', () => {
  const { rerender } = render(<VirtualizedFileGrid {...props} resolveDestination={allPlaced} />);
  expect(lastRowHeight()).toBeLessThan(REVIEW_HEIGHT);
  rerender(<VirtualizedFileGrid {...props} resolveDestination={oneHeld} />);
  expect(lastRowHeight()).toBeGreaterThanOrEqual(REVIEW_HEIGHT);
});
