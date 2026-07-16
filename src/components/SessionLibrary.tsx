/**
 * AIV-25 session library (plan Task 25) — topbar entry opening a dialog that
 * lists the IndexedDB library newest-first (date + duration + speaker count).
 *
 *  - Open   → the v1 resume path (importSession: exact restore, 'stopped');
 *             confirm-overwrite when a session is active (same dialog
 *             pattern as the AIV-24 import confirm).
 *  - Delete → confirm dialog, then remove from IndexedDB + the list.
 *  - Empty library → friendly empty state.
 *  - IndexedDB unavailable (private mode) → the entry is disabled with a
 *    tooltip; autosave is unaffected.
 */
import { useCallback, useEffect, useState } from 'react';
import { useSession } from '../session/SessionProvider';
import { formatClock } from '../session/controller';
import type { SessionDocumentV1 } from '../session/document';

export default function SessionLibrary() {
  const { library, libraryUnavailable, importSession, phase, sessionId } = useSession();
  const [open, setOpen] = useState(false);
  const [docs, setDocs] = useState<SessionDocumentV1[] | null>(null); // null = loading
  const [pendingOpen, setPendingOpen] = useState<SessionDocumentV1 | null>(null);
  const [pendingDelete, setPendingDelete] = useState<SessionDocumentV1 | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    if (!library) return;
    library
      .list()
      .then(setDocs)
      .catch(() => {
        setDocs([]);
        setError('Could not read the session library.');
      });
  }, [library]);

  // (Re)load the list whenever the panel opens — Stop/autosave may have
  // added sessions since the last look.
  useEffect(() => {
    if (open) refresh();
  }, [open, refresh]);

  const openSession = useCallback(
    async (doc: SessionDocumentV1) => {
      setOpen(false);
      await importSession(doc); // v1 resume path: exact restore, 'stopped'
    },
    [importSession],
  );

  const handleOpenClick = (doc: SessionDocumentV1) => {
    if (phase !== 'idle') {
      setPendingOpen(doc); // confirm-overwrite when a session is active
      return;
    }
    void openSession(doc);
  };

  const handleDelete = async (doc: SessionDocumentV1) => {
    setPendingDelete(null);
    if (!library) return;
    try {
      await library.delete(doc.metadata.sessionId);
    } catch {
      setError('Could not delete the session.');
    }
    refresh();
  };

  const disabled = !library;
  const title = libraryUnavailable
    ? 'Session library unavailable — this browser blocks IndexedDB (private mode?)'
    : disabled
      ? 'Opening the session library…'
      : 'Session library';

  return (
    <>
      <button
        type="button"
        className="icon-btn"
        aria-label="Session library"
        title={title}
        disabled={disabled}
        data-testid="library-button"
        onClick={() => setOpen(true)}
      >
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V4a2 2 0 0 0-2-2H6.5A2.5 2.5 0 0 0 4 4.5v15z" />
          <path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5" />
        </svg>
        Library
      </button>
      {libraryUnavailable && (
        <span className="status-pill error" role="status" data-testid="library-unavailable">
          Library unavailable
        </span>
      )}

      {open && (
        <div className="dialog-overlay">
          <div
            className="dialog library-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="library-title"
            data-testid="library-panel"
          >
            <h2 id="library-title">Session library</h2>
            {error && (
              <p role="alert" data-testid="library-error">
                {error}
              </p>
            )}
            {docs === null ? (
              <p>Loading…</p>
            ) : docs.length === 0 ? (
              <p data-testid="library-empty">
                No saved sessions yet — sessions land here automatically as you record.
              </p>
            ) : (
              <ul className="library-list" data-testid="library-list">
                {docs.map((doc) => {
                  const { sessionId: id, startedAt, durationMs } = doc.metadata;
                  const speakerCount = Object.keys(doc.speakers.labels).length;
                  return (
                    <li key={id} className="library-row" data-session-id={id}>
                      <div className="library-row-info">
                        <span className="library-row-date">
                          {new Date(startedAt).toLocaleString()}
                        </span>
                        <span className="meta">
                          {formatClock(durationMs)} · {speakerCount}{' '}
                          {speakerCount === 1 ? 'speaker' : 'speakers'}
                          {id === sessionId ? ' · current' : ''}
                        </span>
                      </div>
                      <div className="library-row-actions">
                        <button
                          type="button"
                          className="btn"
                          aria-label={`Open session from ${new Date(startedAt).toLocaleString()}`}
                          onClick={() => handleOpenClick(doc)}
                        >
                          Open
                        </button>
                        <button
                          type="button"
                          className="btn danger"
                          aria-label={`Delete session from ${new Date(startedAt).toLocaleString()}`}
                          onClick={() => setPendingDelete(doc)}
                        >
                          Delete
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={() => setOpen(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingOpen && (
        <div className="dialog-overlay">
          <div
            className="dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="library-open-confirm-title"
            data-testid="library-open-confirm"
          >
            <h2 id="library-open-confirm-title">Replace the current session?</h2>
            <p>
              Opening this session will end and replace the session in progress. This cannot be
              undone.
            </p>
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={() => setPendingOpen(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  const doc = pendingOpen;
                  setPendingOpen(null);
                  if (doc) void openSession(doc);
                }}
              >
                Replace session
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingDelete && (
        <div className="dialog-overlay">
          <div
            className="dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="library-delete-confirm-title"
            data-testid="library-delete-confirm"
          >
            <h2 id="library-delete-confirm-title">Delete this session?</h2>
            <p>
              The session from {new Date(pendingDelete.metadata.startedAt).toLocaleString()} will
              be removed from the library. This cannot be undone.
            </p>
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={() => setPendingDelete(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn danger primary"
                onClick={() => void handleDelete(pendingDelete)}
              >
                Delete session
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
