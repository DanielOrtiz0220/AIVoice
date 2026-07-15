import type { LiveSession } from '../live/useLiveSession';

/**
 * Record button + status pill (Task 7 wiring, Task 8 styling) — uses the
 * mockup `.rec-btn` / `.status-pill` classes; the real session-lifecycle
 * button lands in AIV-23.
 */
export default function RecordButton({ session }: { session: LiveSession }) {
  const recording = session.state === 'recording' || session.state === 'connecting';
  return (
    <>
      {session.state === 'recording' && (
        <span className="status-pill">
          <span className="rec-dot" />
          Recording
        </span>
      )}
      {session.state === 'error' && session.error && (
        <span className="status-pill error" role="alert">
          {session.error}
        </span>
      )}
      <button
        type="button"
        className={recording ? 'rec-btn live' : 'rec-btn idle'}
        aria-label={recording ? 'Stop recording' : 'Start recording'}
        onClick={() => (recording ? session.stop() : session.start())}
        disabled={session.state === 'stopping'}
      >
        <span className="glyph" />
        {recording ? 'Stop' : 'Start recording'}
      </button>
    </>
  );
}
