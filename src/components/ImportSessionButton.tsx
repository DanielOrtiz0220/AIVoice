/**
 * AIV-24 topbar Import button — file picker → parseSessionDocument → exact
 * restore into state 'stopped'. Strictly client-side (FileReader, zero
 * network).
 *
 * - Bad file (wrong schema / newer version / malformed) → the typed
 *   SessionDocumentError message is surfaced inline (role=alert).
 * - A session is active (any phase but idle) → confirm-overwrite dialog
 *   before the restore replaces it.
 */
import { useRef, useState } from 'react';
import { useSession } from '../session/SessionProvider';
import {
  SessionDocumentError,
  parseSessionDocument,
  type SessionDocumentV1,
} from '../session/document';

function readFileText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error('file read failed'));
    reader.readAsText(file);
  });
}

export default function ImportSessionButton() {
  const { importSession, phase } = useSession();
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingDoc, setPendingDoc] = useState<SessionDocumentV1 | null>(null);

  const handleFile = async (file: File) => {
    setError(null);
    let doc: SessionDocumentV1;
    try {
      doc = parseSessionDocument(await readFileText(file));
    } catch (e) {
      setError(
        e instanceof SessionDocumentError ? e.message : 'Could not read the selected file.',
      );
      return;
    }
    if (phase !== 'idle') {
      setPendingDoc(doc); // confirm-overwrite when a session is active
      return;
    }
    await importSession(doc);
  };

  const onChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-picking the same file
    if (file) await handleFile(file);
  };

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept="application/json,.json"
        style={{ display: 'none' }}
        aria-label="Session file"
        data-testid="import-file-input"
        onChange={(e) => void onChange(e)}
      />
      <button
        type="button"
        className="icon-btn"
        aria-label="Import session"
        onClick={() => {
          setError(null);
          inputRef.current?.click();
        }}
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
          <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" />
        </svg>
        Import
      </button>
      {error && (
        <span className="status-pill error" role="alert" data-testid="import-error">
          {error}
        </span>
      )}
      {pendingDoc && (
        <div className="dialog-overlay">
          <div
            className="dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="import-confirm-title"
            data-testid="import-confirm"
          >
            <h2 id="import-confirm-title">Replace the current session?</h2>
            <p>
              Importing this file will end and replace the session in progress. This cannot be
              undone.
            </p>
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={() => setPendingDoc(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  const doc = pendingDoc;
                  setPendingDoc(null);
                  if (doc) void importSession(doc);
                }}
              >
                Replace session
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
