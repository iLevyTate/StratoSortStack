// @ts-check
/**
 * useOrganizeSuggestions: the suggestion engine's ranked destinations for the
 * files waiting in Organize (decision D1, 2026-09-29).
 *
 * Fetches `suggestions.getBatchSuggestions` in chunks, with text generation
 * and folder-improvement candidates off, so a batch of files ranks from
 * embeddings, learned placements and feedback memory in seconds rather than
 * one LLM call per file. Each analysis is fetched once per smart-folder set: a
 * later edit on the card does not refetch, so the ranking stays what the app
 * suggested before the user chose. Files the engine has no answer for, and
 * any failed chunk, fall back to name matching in `resolveOrganizeDestination`.
 * Files it marks as needing review do not: they wait for the user.
 *
 * @module organize/useOrganizeSuggestions
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { createLogger } from '../../../shared/logger';
import { toCanonicalPath } from '../../utils/canonicalPath';
import { normalizeEngineEntry } from './organizeDestination';
import { useServicesReady } from '../../hooks/useServicesReady';

const logger = createLogger('useOrganizeSuggestions');

export const SUGGESTION_CHUNK_SIZE = 25;

export const RANKING_OPTIONS = Object.freeze({
  includeStructureAnalysis: false,
  skipGeneration: true,
  skipImprovementCandidates: true
});

// Fields the engine never reads and that can be large (full text,
// transcripts). They would only inflate the IPC payload. rawText (a 2,000
// character text preview) also reads as a path to the preload sanitizer when
// it holds slashes, which blanked it with a misleading "blocked file path"
// warning.
const HEAVY_ANALYSIS_KEYS = [
  'rawText',
  'extractedText',
  'ocrText',
  'transcript',
  'transcriptSegments',
  'keyframes',
  'embedding',
  'chunks'
];

/**
 * @param {any} file
 * @returns {Record<string, any>} the analysisFileSchema shape the IPC accepts
 */
export function toSuggestionFile(file) {
  /** @type {Record<string, any>} */
  const analysis = { ...(file?.analysis || {}) };
  for (const key of HEAVY_ANALYSIS_KEYS) delete analysis[key];
  const name =
    file?.name ||
    String(file?.path || '')
      .split(/[\\/]/)
      .pop() ||
    '';
  const dot = name.lastIndexOf('.');
  return {
    path: file.path,
    name,
    extension: file?.extension || (dot > 0 ? name.slice(dot + 1) : undefined),
    ...(Number.isFinite(file?.size) ? { size: file.size } : {}),
    ...(typeof file?.type === 'string' ? { type: file.type } : {}),
    analysis
  };
}

/** @param {any[]} smartFolders */
function folderSignature(smartFolders) {
  return (Array.isArray(smartFolders) ? smartFolders : [])
    .map((f) =>
      [
        f?.id || '',
        toCanonicalPath(f?.path) || '',
        f?.name || '',
        // What a folder is for decides what ranks into it: a reworded
        // description or new keywords re-rank the files, with no reanalysis.
        f?.description || '',
        Array.isArray(f?.keywords) ? f.keywords.join(',') : ''
      ].join('|')
    )
    .sort()
    .join('\n');
}

/**
 * @param {any[]} files - files ready to organize (with analysis)
 * @param {any[]} smartFolders
 * @returns {{ suggestionsByPath: Map<string, import('./organizeDestination').EngineSuggestion>, isRanking: boolean }}
 */
export function useOrganizeSuggestions(files, smartFolders) {
  const [suggestionsByPath, setSuggestionsByPath] = useState(
    () => /** @type {Map<string, import('./organizeDestination').EngineSuggestion>} */ (new Map())
  );
  const [ranking, setRanking] = useState(false);
  const requestedRef = useRef(
    /** @type {Map<string, { analyzedAt: unknown, request: symbol|null }>} */ (new Map())
  );
  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  const signature = useMemo(() => folderSignature(smartFolders), [smartFolders]);
  const hasFolders = signature.length > 0;
  // Until main's services are up the handler answers every chunk with
  // success:false, and those files were already marked requested: they kept
  // name matching (and lost their review holds) for the whole visit.
  const servicesState = useServicesReady();
  const servicesReady = servicesState === 'ready';

  // A different smart-folder set invalidates every ranking. Declared before
  // the fetch effect so the reset runs first on the same commit.
  useEffect(() => {
    generationRef.current += 1;
    requestedRef.current = new Map();
    setRanking(false);
    // Returning the same empty map lets React skip the render on mount.
    setSuggestionsByPath((prev) => (prev.size === 0 ? prev : new Map()));
  }, [signature]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      // Unmount: results still in flight must not touch state.
      mountedRef.current = false;
      generationRef.current += 1;
    };
  }, []);

  useEffect(() => {
    const api = window?.electronAPI?.suggestions?.getBatchSuggestions;
    if (typeof api !== 'function' || !hasFolders || !servicesReady) return;
    const requested = requestedRef.current;
    const request = Symbol();
    const active = new Set();
    const invalidated = new Set();
    const pending = (Array.isArray(files) ? files : []).filter((file) => {
      const key = toCanonicalPath(file?.path);
      if (!key || !file?.analysis || active.has(key)) return false;
      active.add(key);
      // Discover stamps each completed analysis. Editing a card changes
      // the category or name but leaves that timestamp intact.
      const previous = requested.get(key);
      if (previous && previous.analyzedAt === file.analyzedAt) return false;
      if (previous) invalidated.add(key);
      requested.set(key, { analyzedAt: file.analyzedAt, request });
      return true;
    });
    for (const key of requested.keys()) {
      if (active.has(key)) continue;
      invalidated.add(key);
      requested.delete(key);
    }
    if (invalidated.size) {
      setSuggestionsByPath((prev) => {
        const next = new Map(prev);
        invalidated.forEach((key) => next.delete(key));
        return next;
      });
      setRanking([...requested.values()].some((entry) => entry.request !== null));
    }
    if (pending.length === 0) return;

    const generation = generationRef.current;
    const current = () => generation === generationRef.current;

    setRanking(true);
    (async () => {
      try {
        for (let i = 0; i < pending.length; i += SUGGESTION_CHUNK_SIZE) {
          if (!current()) return;
          const chunk = pending
            .slice(i, i + SUGGESTION_CHUNK_SIZE)
            .filter((file) => requested.get(toCanonicalPath(file.path))?.request === request);
          if (!chunk.length) continue;
          let response;
          try {
            response = await api(chunk.map(toSuggestionFile), RANKING_OPTIONS);
          } catch (error) {
            logger.debug('Ranking chunk failed; those files use name matching', {
              count: chunk.length,
              error: /** @type {any} */ (error)?.message
            });
            continue;
          }
          if (!current()) return;
          if (!response?.success || !Array.isArray(response.groups)) continue;

          /** @type {Map<string, import('./organizeDestination').EngineSuggestion>} */
          const updates = new Map();
          const entries = [
            ...response.groups.flatMap((/** @type {any} */ group) =>
              Array.isArray(group?.files) ? group.files : []
            ),
            // Files that need review with no default folder to hold them.
            ...(Array.isArray(response.unassigned) ? response.unassigned : [])
          ];
          for (const entry of entries) {
            const key = toCanonicalPath(entry?.path);
            // A reanalysis or removal may have superseded this response
            // while other files in its chunk are still current.
            if (requested.get(key)?.request !== request) continue;
            const normalized = normalizeEngineEntry(entry);
            if (key && normalized) updates.set(key, normalized);
          }
          if (updates.size > 0) {
            setSuggestionsByPath((prev) => {
              const next = new Map(prev);
              updates.forEach((value, key) => next.set(key, value));
              return next;
            });
          }
        }
      } finally {
        if (mountedRef.current && current()) {
          let stillRanking = false;
          for (const entry of requested.values()) {
            if (entry.request === request) entry.request = null;
            else if (entry.request) stillRanking = true;
          }
          setRanking(stillRanking);
        }
      }
    })();
  }, [files, signature, hasFolders, servicesReady]);

  // Waiting for startup counts as ranking: the ranking runs as soon as it ends.
  return {
    suggestionsByPath,
    isRanking:
      ranking ||
      (servicesState === 'pending' &&
        hasFolders &&
        Boolean(window?.electronAPI?.suggestions?.getBatchSuggestions))
  };
}
