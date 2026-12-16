import React, { useId, useState } from 'react';
import PropTypes from 'prop-types';
import { Text } from '../ui/Typography';

// Words whose trailing period does not end a sentence.
const ABBREVIATIONS = new Set(['e.g.', 'i.e.', 'etc.', 'vs.', 'approx.']);
const SENTENCE_END = /[.!?]\s+(?=["'(A-Z0-9])/g;
// Up to about two lines in a settings row: folding saves no space.
const FOLD_MIN_LENGTH = 100;

/**
 * Split a description into its first sentence and the rest, or return null
 * when there is nothing worth folding (short, one sentence, or not plain text).
 *
 * @param {unknown} text
 * @returns {{ lead: string, rest: string } | null}
 */
export function splitLeadSentence(text) {
  if (typeof text !== 'string' || text.length <= FOLD_MIN_LENGTH) return null;
  for (const match of text.matchAll(SENTENCE_END)) {
    const before = text.slice(0, match.index + 1);
    const lastWord = before.slice(before.lastIndexOf(' ') + 1).toLowerCase();
    if (ABBREVIATIONS.has(lastWord)) continue;
    const rest = text.slice(match.index + match[0].length).trim();
    return rest ? { lead: before.trim(), rest } : null;
  }
  return null;
}

/**
 * A setting's help text. Long descriptions show their first sentence and a
 * "More" toggle; the rest is one click away instead of always on screen.
 */
function SettingDescription({ children, variant = 'small', className = '' }) {
  const [expanded, setExpanded] = useState(false);
  const restId = useId();
  const parts = splitLeadSentence(children);

  if (!parts) {
    return (
      <Text variant={variant} className={className}>
        {children}
      </Text>
    );
  }

  return (
    <Text variant={variant} className={className}>
      {parts.lead}
      {expanded ? <span id={restId}> {parts.rest}</span> : null}{' '}
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        aria-controls={expanded ? restId : undefined}
        className="focus-ring rounded-sm font-medium text-stratosort-blue hover:underline"
      >
        {expanded ? 'Less' : 'More'}
      </button>
    </Text>
  );
}

SettingDescription.propTypes = {
  children: PropTypes.node,
  variant: PropTypes.oneOf(['body', 'small', 'tiny']),
  className: PropTypes.string
};

export default SettingDescription;
