/**
 * "Capture remote call" toggle (AIV-25 two-stream, Task 24 — Chrome-only).
 *
 * Lives in the topbar record cluster. Set BEFORE Start (read once at Start);
 * disabled while a session is connecting/recording/stopping — flipping it
 * mid-session never affects the running session. When enabled, Start shows
 * Chrome's tab picker and, with "Also share tab audio" checked, the session
 * transcribes the shared tab in parallel with the microphone (two streams,
 * two sockets — see src/capture/two-stream.ts).
 */
import { useSession } from '../session/SessionProvider';

export default function TabCaptureToggle() {
  const { captureTab, setCaptureTab, phase } = useSession();
  const locked = phase === 'connecting' || phase === 'recording' || phase === 'stopping';

  return (
    <label
      className={`tab-capture-toggle${locked ? ' locked' : ''}`}
      title="Also transcribe a browser tab's audio (Chrome's share picker opens on Start — check “Also share tab audio”)."
    >
      <input
        type="checkbox"
        checked={captureTab}
        disabled={locked}
        onChange={(e) => setCaptureTab(e.target.checked)}
        aria-label="Capture remote call (Chrome only)"
      />
      <span className="tct-text">
        Capture remote call
        <span className="tct-chip" aria-hidden="true">
          Chrome
        </span>
      </span>
    </label>
  );
}
