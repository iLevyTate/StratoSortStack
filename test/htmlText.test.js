/**
 * @jest-environment node
 *
 * HTML to text in one linear pass: same output as the regex chain it
 * replaced, without its quadratic time on unclosed tags.
 */

const {
  htmlToText,
  stripElementBlocks,
  replaceTags
} = require('../src/main/analysis/extractors/htmlText');
const { decodeHtmlEntities } = require('../src/main/analysis/extractors/htmlEntities');

/** The regex chain the extractors used before. */
function regexHtmlToText(html) {
  return decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script\b[^>]*>/gi, '')
      .replace(/<style[\s\S]*?<\/style\b[^>]*>/gi, '')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

describe('htmlToText', () => {
  test('drops scripts, styles and tags and decodes entities', () => {
    expect(
      htmlToText(
        '<html><head><style>p{}</style><SCRIPT type="x">alert(1)</script ></head>' +
          '<body><p>Caf&eacute; &amp; it&#8217;s</p></body></html>'
      )
    ).toBe('Café & it’s');
  });

  test('keeps an unclosed script opener and the text after it, as before', () => {
    expect(htmlToText('<script>a < b')).toBe(regexHtmlToText('<script>a < b'));
  });

  test('"</scripts>" does not close a script block', () => {
    expect(stripElementBlocks('<script>x</scripts>y</script>z', 'script')).toBe('z');
  });

  test('"<>" stays text, like the regex it replaced', () => {
    expect(replaceTags('a <> b <i>c')).toBe('a <> b  c');
  });

  test('matches the old regex chain on mixed tag soup', () => {
    const pieces = [
      '<script>',
      '</script>',
      '<SCRIPT a=1>',
      '</script >',
      '</scripts>',
      '</script-x>',
      '<style>',
      '</style>',
      '<p>',
      '<',
      '>',
      '<>',
      'a',
      ' ',
      'b&amp;c',
      '<<i>',
      'x>y'
    ];
    let seed = 11;
    const pick = () => pieces[(seed = (seed * 1103515245 + 12345) & 0x7fffffff) % pieces.length];
    for (let i = 0; i < 3000; i++) {
      let html = '';
      for (let j = 0; j < 10; j++) html += pick();
      expect(htmlToText(html)).toBe(regexHtmlToText(html));
    }
  });

  test('stays fast on thousands of unclosed openers', () => {
    const start = Date.now();
    htmlToText('<script'.repeat(40000));
    htmlToText('<a'.repeat(200000));
    htmlToText('<script></script'.repeat(40000));
    expect(Date.now() - start).toBeLessThan(1000);
  });
});
