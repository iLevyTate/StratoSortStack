import React, { useRef, useState, useMemo } from 'react';
import PropTypes from 'prop-types';
import Modal from '../ui/Modal';
import Button from '../ui/Button';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import { selectNamingDefaults, saveNamingDefaults } from '../../store/slices/uiSlice';
import { selectRedactPaths } from '../../store/selectors';
import { filesIpc, smartFoldersIpc } from '../../services/ipc';
import { formatDisplayPath } from '../../utils/pathDisplay';
import {
  MAX_BYTES,
  CSV_TEMPLATE,
  parseConfig,
  planImport,
  exportConfig,
  applyImport
} from '../../../shared/smartFolderTransfer';

function download(text, filename, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function SmartFolderTransfer({ onClose, folders, onRefresh }) {
  const dispatch = useAppDispatch();
  const defaults = useAppSelector(selectNamingDefaults);
  const redactPaths = useAppSelector(selectRedactPaths);
  const [source, setSource] = useState('');
  const [root, setRoot] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [results, setResults] = useState(null);
  const [applyNaming, setApplyNaming] = useState(false);
  const [includeNaming, setIncludeNaming] = useState(false);
  const [confirmedPlan, setConfirmedPlan] = useState(null);
  const [namingResult, setNamingResult] = useState('');
  const running = useRef(false);
  const fileRef = useRef(null);
  const inputVersion = useRef(0);
  const parsed = useMemo(() => {
    if (!source.trim()) return { plan: [], naming: null, error: '' };
    try {
      const config = parseConfig(source);
      return { plan: planImport(config.folders, folders, root), naming: config.naming, error: '' };
    } catch (err) {
      return { plan: [], naming: null, error: err.message };
    }
  }, [source, root, folders]);
  const ready = parsed.plan.filter((item) => item.status === 'ready').length;
  const invalid = parsed.plan.some((item) => item.status === 'invalid');
  // Confirmation belongs to the exact preview and naming choice, not a stale checkbox.
  const planSignature = JSON.stringify({
    plan: parsed.plan,
    naming: applyNaming ? parsed.naming : null
  });
  const confirmed = confirmedPlan === planSignature;
  const resetPreview = () => {
    setConfirmedPlan(null);
    setApplyNaming(false);
    setResults(null);
    setNamingResult('');
    setError('');
  };
  const changeSource = (value) => {
    inputVersion.current += 1;
    setSource(value);
    resetPreview();
  };
  const pickFile = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > MAX_BYTES) {
      changeSource('');
      setError('Configuration file exceeds 1 MiB.');
      return;
    }
    const version = ++inputVersion.current;
    setReading(true);
    try {
      const value = await file.text();
      if (version === inputVersion.current) changeSource(value);
    } catch {
      if (version === inputVersion.current) {
        changeSource('');
        setError('Could not read the selected file.');
      }
    } finally {
      setReading(false);
    }
  };
  const chooseRoot = async () => {
    try {
      const result = await filesIpc.selectDirectory({ purpose: 'destination' });
      if (result?.success && result.path) {
        setRoot(result.path);
        resetPreview();
      }
    } catch {
      setError('Could not select a base directory.');
    }
  };
  const runImport = async () => {
    if (running.current || !confirmed || invalid || parsed.error || (!ready && !applyNaming))
      return;
    running.current = true;
    setBusy(true);
    setResults([]);
    setError('');
    setNamingResult('');
    try {
      // Recompute against a fresh list. If the preview is stale, do not
      // silently apply a changed set of destinations.
      const current = await smartFoldersIpc.get();
      if (!Array.isArray(current)) throw new Error('Could not refresh Smart Folders.');
      const config = parseConfig(source);
      const plan = planImport(config.folders, current, root);
      if (JSON.stringify(plan) !== JSON.stringify(parsed.plan)) {
        setResults(null);
        setConfirmedPlan(null);
        await onRefresh();
        setError('Folders changed since preview. Review the updated plan before importing.');
        return;
      }
      const applied = await applyImport(plan, (folder) => smartFoldersIpc.add(folder), setResults);
      if (applyNaming && parsed.naming) {
        if (applied.some((row) => row.status === 'failed')) {
          setNamingResult('Naming defaults not changed because a destination failed.');
        } else {
          try {
            await dispatch(saveNamingDefaults(parsed.naming)).unwrap();
            setNamingResult('File naming defaults saved.');
          } catch {
            setNamingResult('Destinations processed, but naming defaults could not be saved.');
          }
        }
      }
      await onRefresh();
    } catch (err) {
      setError(err.message || 'Import could not be completed. Refresh before retrying.');
    } finally {
      setBusy(false);
      setConfirmedPlan(null);
      running.current = false;
    }
  };
  const exportFolders = async () => {
    try {
      const current = await smartFoldersIpc.get();
      if (!Array.isArray(current)) throw new Error('Could not load Smart Folders.');
      const naming = includeNaming
        ? {
            namingConvention: defaults.convention,
            dateFormat: defaults.dateFormat,
            caseConvention: defaults.caseConvention,
            separator: defaults.separator
          }
        : null;
      download(exportConfig(current, naming), 'stratosort-smart-folders.json', 'application/json');
    } catch (err) {
      setError(err.message || 'Could not export Smart Folders.');
    }
  };
  const visibleRows = results || parsed.plan;
  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Import or export Smart Folders"
      size="xl"
      closeDisabled={busy}
      closeOnEsc={!busy}
      closeOnOverlayClick={!busy}
    >
      <div className="flex flex-col gap-cozy">
        <p>
          Import CSV or version 1 JSON to add destinations. Existing folders are skipped, never
          replaced. No files are moved or deleted by import. Existing files in new destinations may
          be analyzed by the watcher according to your current settings.
        </p>
        <div className="flex flex-wrap items-center gap-compact">
          <Button
            variant="secondary"
            size="sm"
            disabled={busy || reading}
            onClick={() => fileRef.current?.click()}
          >
            Choose CSV or JSON
          </Button>
          <input
            ref={fileRef}
            type="file"
            aria-label="Smart Folder configuration file"
            accept=".csv,.json,text/csv,application/json"
            className="hidden"
            onChange={pickFile}
            disabled={busy || reading}
          />
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={() => download(CSV_TEMPLATE, 'smart-folders-template.csv', 'text/csv')}
          >
            CSV template
          </Button>
          <Button variant="secondary" size="sm" disabled={busy || reading} onClick={chooseRoot}>
            Choose base directory
          </Button>
          {root && <span>{formatDisplayPath(root, { redact: redactPaths, segments: 2 })}</span>}
        </div>
        <label htmlFor="smart-folder-transfer-source">Configuration (paste CSV or JSON)</label>
        <textarea
          id="smart-folder-transfer-source"
          aria-label="Configuration (paste CSV or JSON)"
          className="form-input-enhanced min-h-32"
          disabled={busy || reading}
          value={source}
          onChange={(event) => changeSource(event.target.value)}
        />
        {parsed.error && <p role="alert">{parsed.error}</p>}
        {error && <p role="alert">{error}</p>}
        {visibleRows.length > 0 && (
          <div className="max-h-64 overflow-auto">
            <table className="w-full text-sm text-left">
              <caption>
                {results ? 'Import results' : 'Import preview'} ({visibleRows.length} records)
              </caption>
              <thead>
                <tr>
                  <th scope="col">Record</th>
                  <th scope="col">Destination</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((item) => (
                  <tr key={item.row}>
                    <td>{item.row}</td>
                    <td>
                      {item.folder?.name}
                      {item.folder && (
                        <div>
                          {formatDisplayPath(item.folder.path, {
                            redact: redactPaths,
                            segments: 2
                          })}
                        </div>
                      )}
                    </td>
                    <td>
                      {item.status}
                      {item.message && <div>{item.message}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!results && invalid && (
          <p role="status">
            Correct invalid records before importing. Conflicting folders are skipped.
          </p>
        )}
        {!results && parsed.naming && (
          <label>
            <input
              type="checkbox"
              aria-label="Also replace application-wide naming defaults"
              disabled={busy || invalid}
              checked={applyNaming}
              onChange={(event) => {
                setApplyNaming(event.target.checked);
                setConfirmedPlan(null);
              }}
            />{' '}
            Also replace application-wide naming defaults with {parsed.naming.namingConvention},{' '}
            {parsed.naming.dateFormat}, {parsed.naming.caseConvention}, separator{' '}
            {JSON.stringify(parsed.naming.separator)}.
          </label>
        )}
        {!results && (ready > 0 || applyNaming) && !invalid && (
          <label>
            <input
              type="checkbox"
              aria-label="I reviewed the destinations and authorize creating missing directories"
              checked={confirmed}
              disabled={busy || reading}
              onChange={(event) => setConfirmedPlan(event.target.checked ? planSignature : null)}
            />{' '}
            I reviewed the destinations and authorize creating missing directories.
          </label>
        )}
        {namingResult && <p role="status">{namingResult}</p>}
        {results && (
          <p role="status">
            {results.filter((row) => row.status === 'added').length} added;{' '}
            {results.filter((row) => row.status === 'skipped').length} skipped;{' '}
            {results.filter((row) => row.status === 'failed').length} failed.{' '}
            {busy ? 'Import in progress…' : 'Review results before retrying.'}
          </p>
        )}
        {!results && (
          <Button
            disabled={
              busy || reading || !confirmed || invalid || !!parsed.error || (!ready && !applyNaming)
            }
            onClick={runImport}
          >
            Import {ready} destination{ready === 1 ? '' : 's'}
          </Button>
        )}
        <hr />
        <p>
          JSON export contains destination names, absolute paths, descriptions and keywords. It
          excludes files, secrets, cloud routing, and the built-in Uncategorized destination.
        </p>
        <label>
          <input
            type="checkbox"
            aria-label="Include application-wide naming defaults"
            checked={includeNaming}
            disabled={busy}
            onChange={(event) => setIncludeNaming(event.target.checked)}
          />{' '}
          Include application-wide naming defaults
        </label>
        <Button variant="secondary" disabled={busy || reading} onClick={exportFolders}>
          Export JSON
        </Button>
      </div>
    </Modal>
  );
}

SmartFolderTransfer.propTypes = {
  onClose: PropTypes.func.isRequired,
  folders: PropTypes.array.isRequired,
  onRefresh: PropTypes.func.isRequired
};

export default SmartFolderTransfer;
