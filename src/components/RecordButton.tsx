/**
 * Final record cluster (AIV-23) — status pill + session timer + record
 * button over the SessionProvider, matching the topbar states in
 * /.plans/designs/main-{idle,live,stopped}-*.html:
 *
 *   idle     → `status-pill idle` "Idle", dim 00:00 timer, red "Start recording"
 *   recording→ pulsing rec-dot "Recording" pill, live timer, outlined "Stop"
 *   stopped  → "Session ended" pill (check), frozen timer, accent "New session"
 *   error    → error pill with the message, "Start recording" (retry)
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useSession } from '../session/SessionProvider';
import { elapsedMs, formatClock } from '../session/controller';

/** The topbar Download slot renders between the timer and the button. */
export default function RecordButton({ downloadSlot }: { downloadSlot?: ReactNode }) {
  const session = useSession();
  const { phase, startedAt, durationMs, error } = session;
  const running = phase === 'connecting' || phase === 'recording';

  // Tick the timer while a session is running; frozen/0 otherwise.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    setNow(Date.now());
    return () => clearInterval(timer);
  }, [running]);

  const clock = formatClock(elapsedMs({ phase, startedAt, durationMs }, now));

  return (
    <>
      {phase === 'recording' && (
        <span className="status-pill">
          <span className="rec-dot" />
          Recording
        </span>
      )}
      {phase === 'idle' && <span className="status-pill idle">Idle</span>}
      {phase === 'stopped' && (
        <span className="status-pill stopped">
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M5 12l5 5L20 7" />
          </svg>
          Session ended
        </span>
      )}
      {phase === 'error' && error && (
        <span className="status-pill error" role="alert">
          {error}
        </span>
      )}
      <span className={phase === 'idle' ? 'timer dim' : 'timer'} data-testid="session-timer">
        {clock}
      </span>
      {downloadSlot}
      {phase === 'stopped' ? (
        <button
          type="button"
          className="rec-btn new"
          aria-label="Start a new session"
          onClick={() => void session.start()}
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M12 5v14M5 12h14" />
          </svg>
          New session
        </button>
      ) : (
        <button
          type="button"
          className={running ? 'rec-btn live' : 'rec-btn idle'}
          aria-label={running || phase === 'stopping' ? 'Stop recording' : 'Start recording'}
          onClick={() => (running ? void session.stop() : void session.start())}
          disabled={phase === 'stopping'}
        >
          <span className="glyph" />
          {running || phase === 'stopping' ? 'Stop' : 'Start recording'}
        </button>
      )}
    </>
  );
}
