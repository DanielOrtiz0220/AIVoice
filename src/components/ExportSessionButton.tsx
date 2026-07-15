/**
 * AIV-24 topbar Export button — downloads the FULL SessionDocumentV1 as
 * pretty-printed JSON via the shared Blob download helper (zero network).
 * Filename: `aivoice-session-<ISO>.json` (colons → `-`, like the transcript
 * download). Enabled whenever a session exists (mid-recording or stopped).
 */
import { useSession } from '../session/SessionProvider';
import { serializeSessionDocument } from '../session/document';
import { downloadTextFile } from '../export/download';

export function sessionFilename(atMs: number): string {
  return `aivoice-session-${new Date(atMs).toISOString().replace(/:/g, '-')}.json`;
}

export default function ExportSessionButton({ now = Date.now }: { now?: () => number }) {
  const { exportDocument, sessionId } = useSession();

  const handleExport = () => {
    const doc = exportDocument();
    if (!doc) return;
    downloadTextFile(sessionFilename(now()), serializeSessionDocument(doc), 'application/json');
  };

  return (
    <button
      type="button"
      className="icon-btn"
      aria-label="Export session"
      disabled={sessionId === null}
      onClick={handleExport}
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
        <path d="M12 15V3m0 0L8 7m4-4l4 4M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" />
      </svg>
      Export
    </button>
  );
}
