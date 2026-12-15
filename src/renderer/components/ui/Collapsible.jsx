import React, { useEffect, useId, useState, useCallback, useMemo, memo } from 'react';
import PropTypes from 'prop-types';
import { ChevronRight } from 'lucide-react';
import { Heading, Text } from './Typography';
import { createLogger } from '../../../shared/logger';

const logger = createLogger('Collapsible');
const Collapsible = memo(function Collapsible({
  title,
  children,
  actions = null,
  defaultOpen = true,
  className = '',
  contentClassName = '',
  persistKey,
  collapsedPreview = null
}) {
  const contentId = useId();
  const titleId = useId();
  const storageKey = persistKey ? `collapsible:${persistKey}` : null;
  const initialOpen = useMemo(() => {
    if (storageKey && typeof window !== 'undefined') {
      try {
        const saved = window.localStorage.getItem(storageKey);
        if (saved === 'true' || saved === 'false') return saved === 'true';
      } catch (error) {
        logger.error('Failed to load collapsible state', {
          error: error.message
        });
      }
    }
    return Boolean(defaultOpen);
  }, [storageKey, defaultOpen]);

  const [isOpen, setIsOpen] = useState(initialOpen);

  const toggle = useCallback(() => {
    setIsOpen((prev) => {
      const next = !prev;
      if (storageKey && typeof window !== 'undefined') {
        try {
          window.localStorage.setItem(storageKey, String(next));
        } catch (error) {
          logger.error('Failed to persist collapsible state', {
            error: error.message
          });
        }
      }
      return next;
    });
  }, [storageKey]);

  // React to external expand/collapse broadcasts via storage events
  useEffect(() => {
    if (!storageKey || typeof window === 'undefined') return undefined;
    const onStorage = (e) => {
      // If key provided and doesn't match ours, ignore. If generic event, still check our key.
      if (e && e.key && e.key !== storageKey) return;
      try {
        const saved = window.localStorage.getItem(storageKey);
        if (saved === 'true' || saved === 'false') {
          setIsOpen(saved === 'true');
        }
      } catch (error) {
        logger.error('Failed to sync collapsible state', {
          error: error.message
        });
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [storageKey]);

  // Prefer explicit styling from callers; fall back to a lightweight card surface.
  // Settings renders many sections; avoid nested heavy blur/padding for better proportions.
  const baseSectionClass = className && className.trim().length > 0 ? className.trim() : 'list-row';
  const sectionClasses = `${baseSectionClass} space-y-3`.trim();
  // Header padding: slightly tighter than a full panel, top and bottom alike so
  // a closed section is a balanced row.
  const headerPadding = 'px-[var(--panel-padding)] py-[calc(var(--panel-padding)*0.5)]';
  // Content padding: use contentClassName if provided, otherwise add default padding
  // Check for any padding class (p-, px-, py-, pt-, pb-, pl-, pr-)
  const hasPadding =
    contentClassName && /(p[xytblr]?-(\d+|\[.+\])|p-(\d+|\[.+\]))/.test(contentClassName);
  const defaultContentPadding = hasPadding
    ? ''
    : 'px-[var(--panel-padding)] pb-[calc(var(--panel-padding)*0.75)]';

  // One control per section: the heading is a button that holds the title and
  // the chevron (the WAI-ARIA disclosure pattern, <h3><button>). There used to
  // be three: the title, a separate chevron button and, while closed, an
  // italic "Expand this section" line.
  return (
    <section className={`${sectionClasses} flex flex-col flex-shrink-0`}>
      <div
        className={`flex items-center justify-between gap-default ${headerPadding} flex-shrink-0`}
      >
        <Heading as="h3" variant="h6" className="m-0 min-w-0 flex-1 leading-tight">
          <button
            type="button"
            id={titleId}
            onClick={toggle}
            className="flex w-full items-center justify-between gap-cozy rounded-md px-1 py-1 -mx-1 text-left hover:bg-system-gray-100/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-stratosort-blue focus-visible:ring-offset-2 focus-visible:ring-offset-surface-primary"
            aria-expanded={isOpen}
            aria-controls={contentId}
          >
            <span className="min-w-0">{title}</span>
            <ChevronRight
              aria-hidden="true"
              className="h-4 w-4 shrink-0 text-system-gray-500"
              style={{
                transitionProperty: 'transform',
                transitionDuration: 'var(--motion-duration-standard)',
                transitionTimingFunction: 'var(--motion-ease-emphasized)',
                transform: isOpen ? 'rotate(90deg)' : 'rotate(0deg)'
              }}
            />
          </button>
        </Heading>
        {actions ? <div className="flex shrink-0 items-center gap-cozy">{actions}</div> : null}
      </div>

      {isOpen ? (
        <div
          id={contentId}
          role="region"
          aria-labelledby={titleId}
          className={`${contentClassName || defaultContentPadding}`.trim()}
        >
          {children}
        </div>
      ) : collapsedPreview ? (
        <Text
          as="div"
          variant="small"
          id={contentId}
          className="px-[var(--panel-padding)] pb-[calc(var(--panel-padding)*0.5)] text-system-gray-500"
        >
          {collapsedPreview}
        </Text>
      ) : (
        <div id={contentId} hidden />
      )}
    </section>
  );
});

Collapsible.propTypes = {
  title: PropTypes.node.isRequired,
  children: PropTypes.node.isRequired,
  actions: PropTypes.node,
  defaultOpen: PropTypes.bool,
  className: PropTypes.string,
  contentClassName: PropTypes.string,
  persistKey: PropTypes.string,
  collapsedPreview: PropTypes.node
};

export default Collapsible;
