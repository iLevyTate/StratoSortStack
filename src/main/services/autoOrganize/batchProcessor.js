// @ts-check
/**
 * Batch Processor
 *
 * Batch processing operations for auto-organize.
 *
 * @module autoOrganize/batchProcessor
 */

const path = require('path');
const { createLogger } = require('../../../shared/logger');
const { sanitizeFile } = require('./fileTypeUtils');
const { getFallbackDestination, buildDestinationPath } = require('./folderOperations');
const { safeSuggestion, resolveSuggestionToSmartFolder } = require('./pathUtils');
const { makeUniqueFileName } = require('../../../shared/namingConventions');
const { generateSecureId } = require('./idUtils');
const { holdForReview } = require('./reviewHold');

const logger = createLogger('AutoOrganize-Batch');
const CONFIDENCE_THRESHOLDS = {
  BASE: 0.75, // Minimum confidence for auto-organization
  FALLBACK: 0.3, // Confidence assigned to fallback destinations
  DEFAULT: 0.75 // Default threshold when not specified
};
/** Used when the engine flagged a file for review without saying why. */
const NEEDS_REVIEW_EXPLANATION = 'No Smart Folder matched this file well; held for review';

/** Legacy batches can supply only a group score. Never replace an explicit
 * low or invalid score with that average.
 * @param {any} file
 * @param {number} groupScore
 * @returns {number|null}
 */
function fileConfidence(file, groupScore) {
  let score = file?.confidence;
  if (score === undefined) score = file?.suggestion?.confidence;
  if (score === undefined) score = groupScore;
  return Number.isFinite(score) && score >= 0 && score <= 1 ? score : null;
}

/**
 * Process batch suggestion results
 *
 * Plans moves only. Learning is recorded where a move completes
 * (batchOrganizeHandler, moveOneFile), never here: a plan may not be executed,
 * and a record made here would be made again after the move.
 * @param {Record<string, any>} batchSuggestions - Batch suggestions from suggestion service
 * @param {Array<any>} files - Files being processed
 * @param {Record<string, any>} options - Processing options (includes confidenceThreshold)
 * @param {Record<string, any>} results - Results object to populate
 * @param {Array<any>} smartFolders - Smart folders
 */
function processBatchResults(batchSuggestions, files, options, results, smartFolders) {
  const { confidenceThreshold, defaultLocation, preserveNames } = options;
  const effectiveThreshold = Number.isFinite(confidenceThreshold)
    ? confidenceThreshold
    : CONFIDENCE_THRESHOLDS.DEFAULT;

  // Track planned destinations within batch to prevent overwrite collisions
  const plannedDestinations = new Map();

  // Create a map of files keyed by path (more stable than name)
  const fileMap = new Map(files.map((f) => [f.path || f.name, f]));

  // Validate groups array defensively
  const groups = Array.isArray(batchSuggestions?.groups) ? batchSuggestions.groups : [];

  // No Smart Folder was a confident match and there is no default folder:
  // the engine left these unassigned. They are held, never moved.
  for (const entry of Array.isArray(batchSuggestions?.unassigned)
    ? batchSuggestions.unassigned
    : []) {
    const file = fileMap.get(entry?.path || entry?.name) || entry;
    if (!file?.path) continue;
    holdForReview(results, file, {
      alternatives: entry.alternatives,
      confidence: 0,
      explanation: entry.explanation || NEEDS_REVIEW_EXPLANATION
    });
  }

  for (const group of groups) {
    // Validate group.files is an array before iterating
    if (!Array.isArray(group?.files)) {
      logger.warn('[AutoOrganize] Skipping group with invalid files array', {
        folder: group?.folder || 'unknown'
      });
      continue;
    }

    for (const fileWithSuggestion of group.files) {
      const lookupKey = fileWithSuggestion.path || fileWithSuggestion.name;
      const file = fileMap.get(lookupKey) || fileWithSuggestion;
      let { suggestion } = fileWithSuggestion;
      const score = fileConfidence(fileWithSuggestion, group.confidence);
      const confidence = score ?? 0;

      // Ensure we have a valid source path
      const sourcePath = file.path || fileWithSuggestion.path;
      if (!sourcePath) {
        logger.warn('[AutoOrganize] Skipping file with no path', { file: file.name || 'unknown' });
        continue;
      }

      // No Smart Folder was a confident match. Whatever the threshold, the
      // file is held: the default folder it was given is not a destination
      // anyone chose.
      if (
        score === null ||
        fileWithSuggestion.needsReview === true ||
        suggestion?.needsReview === true
      ) {
        holdForReview(results, file, {
          suggestion,
          alternatives: fileWithSuggestion.alternatives,
          confidence,
          explanation: fileWithSuggestion.explanation || NEEDS_REVIEW_EXPLANATION
        });
        continue;
      }

      const canonicalSuggestion = resolveSuggestionToSmartFolder(suggestion, smartFolders);

      if (!suggestion) {
        // D2: no suggestion, nothing confident. Offer the rule-based folder
        // for review instead of moving there.
        holdForReview(results, file, {
          explanation: 'No suggestion; held for review',
          fallbackDestination: getFallbackDestination(file, smartFolders, defaultLocation)
        });
        continue;
      }

      // Determine action based on confidence
      if (confidence >= effectiveThreshold && canonicalSuggestion) {
        // High confidence - organize automatically
        // Ensure suggestion folder/path are valid strings
        const safeSuggestionObj = safeSuggestion(canonicalSuggestion);
        let destination = buildDestinationPath(
          file,
          safeSuggestionObj,
          defaultLocation,
          preserveNames
        );
        destination = makeUniqueFileName(destination, plannedDestinations);

        results.organized.push({
          file: sanitizeFile(file),
          suggestion: canonicalSuggestion,
          destination,
          confidence,
          method: 'batch-automatic'
        });

        results.operations.push({
          type: 'move',
          source: sourcePath,
          destination
        });
      } else if (confidence >= effectiveThreshold && !canonicalSuggestion) {
        results.needsReview.push({
          file: sanitizeFile(file),
          suggestion,
          alternatives: fileWithSuggestion.alternatives,
          confidence,
          explanation:
            'Suggestion did not resolve to a configured smart folder. Review required before moving.'
        });
      } else {
        // D2: below threshold. Held for review with the engine's pick as the
        // suggestion; it used to be moved into Uncategorized.
        holdForReview(results, file, {
          suggestion,
          alternatives: fileWithSuggestion.alternatives,
          confidence,
          explanation: `Batch suggestion with ${Math.round(confidence * 100)}% confidence; held for review.`
        });
      }
    }
  }
}

/**
 * Batch organize with automatic confidence-based filtering
 *
 * Plans moves only; like processBatchResults, it records no learning.
 * @param {Array<any>} files - Files to organize
 * @param {Array<any>} smartFolders - Smart folders
 * @param {Record<string, any>} options - Options (includes confidenceThreshold)
 * @param {Record<string, any>} suggestionService - Suggestion service
 * @param {Record<string, any>} thresholds - Confidence thresholds (for backwards compatibility)
 * @param {(...args: any[]) => any} [buildDestFn] - Optional custom buildDestinationPath function
 * @returns {Promise<Object>} Batch results
 */
async function batchOrganize(
  files,
  smartFolders,
  options,
  suggestionService,
  thresholds = {},
  buildDestFn = buildDestinationPath
) {
  const { confidenceThreshold = thresholds.confidence ?? CONFIDENCE_THRESHOLDS.DEFAULT } = options;

  logger.info('[AutoOrganize] Starting batch organization', {
    fileCount: files.length
  });

  // Get batch suggestions
  const batchSuggestions = await suggestionService.getBatchSuggestions(files, smartFolders);

  if (!batchSuggestions?.success) {
    throw new Error('Failed to get batch suggestions');
  }

  /** @type {{ operations: any[], groups: any[], skipped: any[], failed: any[] }} */
  const results = {
    operations: [],
    groups: [],
    skipped: [],
    failed: []
  };

  // Track planned destinations across all groups in the batch to prevent cross-group collisions
  const plannedDestinations = new Map();

  // Needs review with no default folder: the engine left these unassigned.
  const unassigned = Array.isArray(batchSuggestions.unassigned) ? batchSuggestions.unassigned : [];
  if (unassigned.length > 0) {
    results.skipped.push({
      folder: null,
      files: unassigned,
      confidence: 0,
      reason: 'Needs review'
    });
  }

  // Process groups with error handling
  const groups = Array.isArray(batchSuggestions.groups) ? batchSuggestions.groups : [];
  for (const group of groups) {
    if (!Array.isArray(smartFolders) || smartFolders.length === 0) {
      results.skipped.push({
        folder: group.folder,
        files: group.files,
        confidence: group.confidence,
        reason: 'No smart folders configured'
      });
      continue;
    }

    // Validate group.files is an array before iterating
    if (!Array.isArray(group?.files)) {
      logger.warn('[AutoOrganize] Skipping group with invalid files array in batchOrganize', {
        folder: group?.folder || 'unknown'
      });
      continue;
    }
    // A file no Smart Folder matched confidently is never auto-approved, even
    // in a group whose average clears the threshold.
    const reviewFiles = group.files.filter((/** @type {any} */ file) => {
      if (file?.needsReview === true || file?.suggestion?.needsReview === true) return true;
      const score = fileConfidence(file, group.confidence);
      return (
        score === null || (group.confidence >= confidenceThreshold && score < confidenceThreshold)
      );
    });
    if (reviewFiles.length > 0) {
      results.skipped.push({
        folder: group.folder,
        files: reviewFiles,
        confidence: group.confidence,
        reason: 'Needs review'
      });
    }
    const groupFiles = group.files.filter((/** @type {any} */ f) => !reviewFiles.includes(f));
    if (groupFiles.length === 0) continue;

    try {
      if (group.confidence >= confidenceThreshold) {
        // Auto-approve high confidence groups, but only if they map to a smart folder.
        const canonicalGroup = resolveSuggestionToSmartFolder(group, smartFolders);
        if (!canonicalGroup) {
          // D2: a confident group whose folder is not a configured smart
          // folder is held, not dumped into Uncategorized.
          results.skipped.push({
            folder: group.folder,
            files: groupFiles,
            confidence: group.confidence,
            reason: 'Not a smart folder; held for review'
          });
          continue;
        }
        const groupOperations = [];
        const groupFailures = [];

        for (const file of groupFiles) {
          if (!file?.path) {
            const timestamp = new Date().toISOString();
            logger.warn('[AutoOrganize] Skipping file with missing path in batch', {
              fileName: file?.name || 'unknown'
            });
            groupFailures.push({
              file,
              error: 'Missing file path',
              filePath: file?.path || null,
              timestamp
            });
            continue;
          }

          try {
            // Ensure folder and path are valid strings
            const safeGroup = safeSuggestion(canonicalGroup);
            const folderName = safeGroup.folder;
            const folderPath = safeGroup.path;

            if (!folderPath) {
              throw new Error('Resolved smart folder is missing a path');
            }

            let destination = buildDestFn(
              file,
              { folder: folderName, path: folderPath },
              options.defaultLocation || 'Documents',
              options.preserveNames
            );

            destination = makeUniqueFileName(destination, plannedDestinations);

            groupOperations.push({
              type: 'move',
              source: file.path,
              destination
            });
          } catch (fileError) {
            const errorDetails = {
              filePath: file.path,
              fileName: file.name || path.basename(file.path),
              batchId: generateSecureId('batch'),
              timestamp: new Date().toISOString(),
              error: fileError.message,
              errorStack: fileError.stack
            };

            logger.error('[AutoOrganize] Failed to process file in batch:', errorDetails);

            groupFailures.push({
              file,
              error: fileError.message,
              filePath: file.path,
              timestamp: errorDetails.timestamp
            });
          }
        }

        // Add successful operations
        results.operations.push(...groupOperations);

        // Track failed files
        if (groupFailures.length > 0) {
          results.failed.push(...groupFailures);
        }

        // Only add group if at least some files succeeded
        if (groupOperations.length > 0) {
          // Use path-based comparison instead of object reference equality
          const failedPaths = new Set(groupFailures.map((failure) => failure.filePath));
          results.groups.push({
            folder: canonicalGroup.folder,
            files: groupFiles.filter((/** @type {any} */ f) => f?.path && !failedPaths.has(f.path)),
            confidence: group.confidence,
            autoApproved: true,
            partialSuccess: groupFailures.length > 0
          });
        }
      } else {
        // Skip low confidence groups or groups with no valid smart folder, putting them in skipped/manual review
        results.skipped.push({
          folder: group.folder,
          files: groupFiles,
          confidence: group.confidence,
          reason: group.confidence < confidenceThreshold ? 'Low confidence' : 'Not a smart folder'
        });
      }
    } catch (groupError) {
      const groupErrorDetails = {
        folder: group.folder,
        folderPath: group.path,
        fileCount: group.files ? group.files.length : 0,
        batchId: generateSecureId('batch'),
        timestamp: new Date().toISOString(),
        error: groupError.message,
        errorStack: groupError.stack
      };

      logger.error('[AutoOrganize] Failed to process group in batch:', groupErrorDetails);

      results.failed.push({
        group: group.folder,
        files: group.files,
        error: groupError.message,
        timestamp: groupErrorDetails.timestamp,
        batchId: groupErrorDetails.batchId
      });
    }
  }

  logger.info('[AutoOrganize] Batch organization complete', {
    operationCount: results.operations.length,
    groupCount: results.groups.length,
    skippedCount: results.skipped.length
  });

  return results;
}

module.exports = {
  generateSecureId,
  processBatchResults,
  batchOrganize
};
