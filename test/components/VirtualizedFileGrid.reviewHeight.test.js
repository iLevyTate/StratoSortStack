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
let mockFirstRow = 0;
jest.mock('react-window', () => ({
  List: ({ listRef, rowHeight, rowComponent: Row, rowProps }) => {
    mockRowHeights.push(rowHeight);
    return (
      <div
        data-testid="list"
        ref={(element) => {
          listRef.current = element && { element };
        }}
      >
        <Row index={mockFirstRow} style={{ height: rowHeight }} {...rowProps} />
        <Row index={mockFirstRow + 1} style={{ height: rowHeight }} {...rowProps} />
      </div>
    );
  }
}));

jest.mock('../../src/renderer/components/organize/ReadyFileItem', () => ({
  __esModule: true,
  default: ({ file, routing }) => (
    <div
      data-testid={`card-${routing?.source}`}
      ref={(node) => {
        // JSDOM has no layout. Model the 20px row gap and variable content
        // height on the mounted cards, independent of the hidden sample.
        const row = node?.parentElement?.parentElement;
        if (!row?.style.height || !routing?.engine?.contentHeight) return;
        Object.defineProperties(node, {
          clientHeight: { configurable: true, get: () => parseFloat(row.style.height) - 20 },
          scrollHeight: { configurable: true, value: routing.engine.contentHeight }
        });
      }}
    >
      {file.name}
    </div>
  )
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
    if (this.style.height) return { width: 320, height: parseFloat(this.style.height) };
    const held = this.querySelector?.('[data-testid="card-review"]');
    return { width: 320, height: held ? REVIEW_HEIGHT : PLAIN_HEIGHT };
  });
});

beforeEach(() => {
  mockRowHeights.length = 0;
  mockFirstRow = 0;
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

const mixedReviews = (file) => ({
  source: 'review',
  folder: null,
  engine: { contentHeight: { 'file-1.pdf': 660, 'file-4.pdf': 720 }[file.name] || REVIEW_HEIGHT }
});

test('a short first review does not clip the tallest visible card with wrapped choices', () => {
  render(<VirtualizedFileGrid {...props} resolveDestination={mixedReviews} />);
  expect(lastRowHeight()).toBeGreaterThanOrEqual(720 + 20);
});

test('late choices can grow rows even after a shorter review was measured', () => {
  const { rerender } = render(<VirtualizedFileGrid {...props} resolveDestination={oneHeld} />);
  expect(lastRowHeight()).toBeLessThan(720);
  rerender(<VirtualizedFileGrid {...props} resolveDestination={mixedReviews} />);
  expect(lastRowHeight()).toBeGreaterThanOrEqual(720 + 20);
});

test('late review choices preserve the visible row and its scroll offset', () => {
  // At one column, the file index is also the logical row index.
  mockFirstRow = 70;
  const offset = 37;
  const grid = (resolveDestination) => (
    <VirtualizedFileGrid {...props} containerWidth={320} resolveDestination={resolveDestination} />
  );
  const { rerender } = render(grid(oneHeld));
  const list = screen.getByTestId('list');
  const before = lastRowHeight();
  list.scrollTop = mockFirstRow * before + offset;
  const notified = [];
  list.addEventListener('scroll', () => notified.push(list.scrollTop));

  rerender(
    grid((file) =>
      file === files[mockFirstRow]
        ? { source: 'review', folder: null, engine: { contentHeight: 720 } }
        : oneHeld(file)
    )
  );

  const after = lastRowHeight();
  expect(after).toBeGreaterThan(before);
  expect(screen.getByTestId('list')).toBe(list);
  expect(Math.floor(list.scrollTop / after)).toBe(mockFirstRow);
  expect(list.scrollTop % after).toBe(offset);
  expect(notified).toContain(mockFirstRow * after + offset);
});

test('a smaller batch can shrink again without carrying over tall choices', () => {
  const { rerender } = render(<VirtualizedFileGrid {...props} resolveDestination={mixedReviews} />);
  expect(lastRowHeight()).toBeGreaterThanOrEqual(720 + 20);
  rerender(
    <VirtualizedFileGrid {...props} files={files.slice(0, 224)} resolveDestination={oneHeld} />
  );
  expect(lastRowHeight()).toBeGreaterThanOrEqual(REVIEW_HEIGHT);
  expect(lastRowHeight()).toBeLessThan(720);
});
