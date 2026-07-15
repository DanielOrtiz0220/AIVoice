/**
 * AIV-24 mount-time resume prompt — shown when the autosave slot holds a
 * parseable session (corrupt slots are cleared silently upstream and never
 * reach this component).
 *
 *   Resume  → exact restore of the autosaved document into state 'stopped'
 *   Discard → clear the slot, stay on the fresh idle state
 */
import { useSession } from '../session/SessionProvider';
import { formatClock } from '../session/controller';

export default function ResumePrompt() {
  const { pendingResume, resumeAutosave, discardAutosave, phase } = useSession();
  // Only meaningful before any interaction (idle) — Start clears the slot.
  if (!pendingResume || phase !== 'idle') return null;

  const { startedAt, durationMs } = pendingResume.metadata;
  const speakerCount = Object.keys(pendingResume.speakers.labels).length;

  return (
    <div className="dialog-overlay">
      <div
        className="dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="resume-title"
        data-testid="resume-prompt"
      >
        <h2 id="resume-title">Resume previous session?</h2>
        <p>
          An unsaved session from this browser was found — {speakerCount}{' '}
          {speakerCount === 1 ? 'speaker' : 'speakers'},{' '}
          {pendingResume.transcript.deltas.length} transcript update
          {pendingResume.transcript.deltas.length === 1 ? '' : 's'}.
        </p>
        <p className="meta">
          {new Date(startedAt).toLocaleString()} · {formatClock(durationMs)}
        </p>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={discardAutosave}>
            Discard
          </button>
          <button type="button" className="btn primary" onClick={resumeAutosave}>
            Resume
          </button>
        </div>
      </div>
    </div>
  );
}
