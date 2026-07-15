import type { LiveSession } from '../live/useLiveSession';

/**
 * Crude record button (Task 7 wiring) — the real session-lifecycle button
 * lands in AIV-23.
 */
export default function RecordButton({ session }: { session: LiveSession }) {
  const recording = session.state === 'recording' || session.state === 'connecting';
  return (
    <>
      <button
        type="button"
        aria-label={recording ? 'Stop recording' : 'Start recording'}
        onClick={() => (recording ? session.stop() : session.start())}
        disabled={session.state === 'stopping'}
      >
        {recording ? '■ Stop' : '● Record'}
      </button>
      <span style={{ fontSize: 12, opacity: 0.6 }}>{session.state}</span>
      {session.error && (
        <span role="alert" style={{ fontSize: 12, color: '#E5484D' }}>
          {session.error}
        </span>
      )}
    </>
  );
}
