/**
 * @jest-environment jsdom
 */
// The virtualized Organize grid (221+ files) picks its column count in JS;
// the smaller grid uses CSS grid-adaptive-lg (minmax(320px, 1fr), 32px gap).
// Both must agree, or a batch crossing the threshold reflows.
import { getColumnCount } from '../../src/renderer/components/organize/VirtualizedFileGrid';

describe('VirtualizedFileGrid getColumnCount', () => {
  test('counts the gaps the way CSS auto-fit does', () => {
    // 4 columns need 4 * 320 + 3 * 32 = 1376px.
    expect(getColumnCount(1375)).toBe(3);
    expect(getColumnCount(1376)).toBe(4);
  });

  test('grows with the window instead of capping', () => {
    expect(getColumnCount(2176)).toBe(6);
  });

  test('always shows at least one column', () => {
    expect(getColumnCount(0)).toBe(1);
    expect(getColumnCount(200)).toBe(1);
  });
});
