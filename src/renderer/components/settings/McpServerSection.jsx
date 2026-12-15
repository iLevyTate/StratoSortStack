import React from 'react';
import PropTypes from 'prop-types';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import SettingsCard from './SettingsCard';
import SettingRow from './SettingRow';
import Button from '../ui/Button';
import { useConfirmDialog } from '../../hooks/useConfirmDialog';
import {
  enableMcpServer,
  disableMcpServer,
  rotateToken,
  getConfigSnippet,
  testConnection,
  refreshStatus,
  statusPushed
} from '../../store/slices/mcpServerSlice';

const DEFAULT_STATE = {
  enabled: false,
  status: 'stopped',
  port: null,
  tokenMasked: null,
  lastError: null,
  notice: null,
  isWorking: false
};

const TOOLS = [
  { name: 'search_documents', desc: 'Find documents by meaning or by exact words.' },
  {
    name: 'chat_with_documents',
    desc: 'Answer a question from your documents and name the files used.'
  },
  { name: 'get_document_summary', desc: 'Read the saved summary of one document.' },
  { name: 'list_smart_folders', desc: 'List your smart folders and where they are.' }
];

// Names users know the clients by; the keys are the ids main expects.
const CLIENT_NAMES = {
  claudeDesktop: 'Claude Desktop',
  cursor: 'Cursor',
  zed: 'Zed',
  other: 'server address and token'
};

// Plain words for the lifecycle states; 'running' shows the address instead.
const STATUS_TEXT = {
  starting: 'Starting…',
  stopped: 'Stopped',
  error: 'Not running. Untick the box, then tick it again to retry.'
};

// The copied setup holds the full bearer token. A minute after copying, it
// is cleared from the clipboard if the clipboard still holds exactly that
// text, so whatever the user copied since is left alone. Module-level so
// leaving Settings doesn't cancel it. Reading needs the window focused (and
// the clipboard-read permission main grants); if the read fails the
// clipboard is left as it is and the note under the buttons still applies.
const CLIPBOARD_CLEAR_MS = 60_000;
let clipboardClearTimer = null;

function scheduleClipboardClear(copiedText) {
  if (clipboardClearTimer) clearTimeout(clipboardClearTimer);
  clipboardClearTimer = setTimeout(async () => {
    clipboardClearTimer = null;
    try {
      const clipboard = navigator.clipboard;
      if (typeof clipboard?.readText !== 'function') return;
      if ((await clipboard.readText()) === copiedText) await clipboard.writeText('');
    } catch {
      // Not focused or not permitted: nothing more we can do safely.
    }
  }, CLIPBOARD_CLEAR_MS);
}

function McpServerSection({ addNotification }) {
  const dispatch = useAppDispatch();
  const { showConfirm, confirmDialog } = useConfirmDialog();
  const { enabled, status, port, tokenMasked, lastError, notice, isWorking } = useAppSelector(
    (s) => s.mcp || DEFAULT_STATE
  );
  const [showToken, setShowToken] = React.useState(false);

  React.useEffect(() => {
    dispatch(refreshStatus());
    // Preload exposes the IPC bridge under `electronAPI`, not `api`. The
    // optional chaining on `window.api?.mcp?` previously swallowed the
    // miss silently, so status pushes from main never reached Redux.
    const off = window.electronAPI?.mcp?.onStatusChanged?.((p) => dispatch(statusPushed(p)));
    return () => off?.();
  }, [dispatch]);

  const onToggle = async (e) => {
    try {
      if (e.target.checked) await dispatch(enableMcpServer()).unwrap();
      else await dispatch(disableMcpServer()).unwrap();
    } catch (err) {
      addNotification?.(`MCP: ${err.message}`, 'error');
    }
  };

  const onRotate = async () => {
    const ok = await showConfirm({
      title: 'Rotate the MCP token?',
      message: 'Every MCP client you set up stops working until you give it the new token.',
      confirmText: 'Rotate token',
      cancelText: 'Cancel',
      variant: 'danger'
    });
    if (!ok) return;
    try {
      await dispatch(rotateToken()).unwrap();
      addNotification?.('Token rotated.', 'success');
    } catch (err) {
      addNotification?.(err.message, 'error');
    }
  };

  const onCopy = async (client) => {
    try {
      const result = await dispatch(getConfigSnippet(client)).unwrap();
      const snippet = result?.snippet || '';
      await navigator.clipboard.writeText(snippet);
      if (snippet) scheduleClipboardClear(snippet);
      addNotification?.(
        client === 'other'
          ? 'Copied the server address and token.'
          : `Copied ${CLIENT_NAMES[client] || 'MCP'} config.`,
        'success'
      );
    } catch (err) {
      addNotification?.(err.message, 'error');
    }
  };

  const onTest = async () => {
    try {
      const res = await dispatch(testConnection()).unwrap();
      addNotification?.(`Connected. Tools: ${(res.tools || []).join(', ')}`, 'success');
    } catch (err) {
      addNotification?.(err.message, 'error');
    }
  };

  return (
    <SettingsCard
      title="MCP server"
      description="Let Claude, Cursor, Zed, or other AI tools search and chat with your StratoSort library. StratoSort itself makes no network calls for this and answers chat with the local model. The tool you connect receives paths, summaries, passages and answers from your library and sends them to its own model, which for Claude, Cursor and Zed is in the cloud."
    >
      <SettingRow
        label="Enable MCP server"
        description="Starts with StratoSort while this box is ticked."
      >
        <input
          type="checkbox"
          aria-label="Enable MCP server"
          checked={enabled}
          onChange={onToggle}
          disabled={isWorking}
        />
      </SettingRow>
      {enabled && (
        <>
          {/* The port was taken, so main replaced the token and moved the
              server: every configured app needs the new setup. */}
          {notice && (
            <p role="status" className="text-stratosort-warning">
              {notice}
            </p>
          )}
          <SettingRow label="Status">
            <div className="flex flex-col gap-compact sm:flex-row sm:items-center sm:gap-cozy">
              <span>
                {status === 'running'
                  ? `● Running on http://127.0.0.1:${port}/mcp`
                  : STATUS_TEXT[status] || status}
              </span>
              <Button onClick={onTest} disabled={status !== 'running'} size="sm">
                Test connection
              </Button>
            </div>
          </SettingRow>
          <SettingRow label="Bearer token">
            <div className="flex flex-col gap-compact sm:flex-row sm:items-center sm:gap-cozy">
              <code>{showToken && tokenMasked ? tokenMasked : '••••••••'}</code>
              {/* Only the first 4 characters ever reach this screen. After a
                  start on launch they are not known until the next toggle. */}
              {tokenMasked && (
                <Button
                  onClick={() => setShowToken((v) => !v)}
                  size="sm"
                  aria-label={showToken ? 'Hide token start' : 'Show start of token'}
                >
                  {showToken ? 'Hide' : 'Show start'}
                </Button>
              )}
              <Button onClick={onRotate} size="sm">
                Rotate
              </Button>
            </div>
          </SettingRow>
          <SettingRow label="Tools exposed" layout="col">
            <ul className="space-y-1">
              {TOOLS.map((t) => (
                <li key={t.name}>
                  <code className="text-sm">{t.name}</code>: {t.desc}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-system-gray-500">
              These tools only read. None of them moves, renames or deletes files.
            </p>
          </SettingRow>
          <SettingRow label="Client setup" layout="col">
            <div className="flex flex-col gap-compact">
              <Button onClick={() => onCopy('claudeDesktop')} variant="outline" size="sm">
                Copy Claude Desktop config
              </Button>
              <Button onClick={() => onCopy('cursor')} variant="outline" size="sm">
                Copy Cursor config
              </Button>
              <Button onClick={() => onCopy('zed')} variant="outline" size="sm">
                Copy Zed config
              </Button>
              <Button
                onClick={() => onCopy('other')}
                variant="outline"
                size="sm"
                title="For other apps, such as Loci, that ask for a server address and a header"
              >
                Copy address and token (other apps)
              </Button>
            </div>
            <p className="mt-2 text-system-gray-500">
              The copied setup contains your access token. After a minute StratoSort clears it from
              the clipboard, if it is still there and the StratoSort window is active.
            </p>
          </SettingRow>
        </>
      )}
      {lastError && (
        <p role="alert" className="text-sm text-stratosort-danger">
          {lastError}
        </p>
      )}
      {confirmDialog}
    </SettingsCard>
  );
}

McpServerSection.propTypes = { addNotification: PropTypes.func };
McpServerSection.defaultProps = { addNotification: undefined };

export default McpServerSection;
