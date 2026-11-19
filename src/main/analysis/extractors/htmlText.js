// @ts-check
'use strict';

/**
 * HTML to plain text in one pass over the input, shared by the main-thread
 * extractor and the text extraction worker.
 *
 * The regex version (`/<script[\s\S]*?<\/script\b[^>]*>/gi`, then
 * `/<[^>]+>/g`) re-scanned to the end of the input from every `<script` or
 * `<` that had no closing match, so a file of repeated unclosed tags took
 * quadratic time: 40,000 `<script` openers took 4.6 s and a 50 MB file far
 * longer, holding an extraction thread the whole time. Here each search
 * starts where the last one ended, and a search that finds nothing ends the
 * scan, since nothing later can match either.
 */

const { decodeHtmlEntities } = require('./htmlEntities');

/**
 * Index of the next match of a global `pattern` of fixed length at or after
 * `from`, or -1.
 * @param {RegExp} pattern global regex whose matches are all `length` long
 * @param {number} length
 * @param {string} text
 * @param {number} from
 * @returns {number}
 */
function nextFixedMatch(pattern, length, text, from) {
  pattern.lastIndex = from;
  return pattern.test(text) ? pattern.lastIndex - length : -1;
}

/**
 * Remove each `<tag ...>...</tag ...>` block. An opening tag with no
 * closing tag after it is left in place, as the regex version did.
 * @param {string} html
 * @param {string} tag lower-case element name
 * @returns {string}
 */
function stripElementBlocks(html, tag) {
  const open = new RegExp(`<${tag}`, 'gi');
  const close = new RegExp(`</${tag}`, 'gi');
  let out = '';
  let pos = 0;
  for (;;) {
    const opened = nextFixedMatch(open, tag.length + 1, html, pos);
    if (opened === -1) break;
    let closed = nextFixedMatch(close, tag.length + 2, html, opened + tag.length + 1);
    // "</scripts" is not a closing tag for <script>: keep looking past it.
    while (closed !== -1 && /\w/.test(html.charAt(closed + tag.length + 2))) {
      closed = nextFixedMatch(close, tag.length + 2, html, closed + 1);
    }
    if (closed === -1) break;
    // End tags may carry whitespace or junk before '>' ("</script >",
    // "</SCRIPT foo>"); browsers still close the element there.
    const gt = html.indexOf('>', closed);
    if (gt === -1) break;
    out += html.slice(pos, opened);
    pos = gt + 1;
  }
  return out + html.slice(pos);
}

/**
 * Replace every `<...>` tag with a space. A `<` with no `>` after it ends
 * the tags: the rest is kept as text.
 * @param {string} html
 * @returns {string}
 */
function replaceTags(html) {
  let out = '';
  let pos = 0;
  for (;;) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) break;
    const gt = html.indexOf('>', lt + 1);
    if (gt === -1) break;
    // "<>" is not a tag (the regex needed one character between).
    out += gt === lt + 1 ? html.slice(pos, gt + 1) : `${html.slice(pos, lt)} `;
    pos = gt + 1;
  }
  return out + html.slice(pos);
}

/**
 * Visible text of an HTML (or tag-soup XML) string, whitespace collapsed.
 * @param {string} html
 * @returns {string}
 */
function htmlToText(html) {
  const withoutBlocks = stripElementBlocks(stripElementBlocks(html, 'script'), 'style');
  return decodeHtmlEntities(replaceTags(withoutBlocks)).replace(/\s+/g, ' ').trim();
}

module.exports = { htmlToText, stripElementBlocks, replaceTags };
