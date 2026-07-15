import { useCallback, useEffect, useRef, useState } from 'react';
import RecordButton from './components/RecordButton';
import CopilotSidebar from './components/CopilotSidebar';
import PanesArea from './panes/PanesArea';
import type { SpeakerPaneData } from './panes/SpeakerPane';
import { useLiveSession, type LiveSession, type LiveState } from './live/useLiveSession';
import { resolveSource } from './vendor/selectSource';
import { createTranscriptStore } from './transcript/store';
import { createSpeakerLabelMap } from './transcript/speakers';
import { serializeForPrompt } from './transcript/serialize';
import { createFixturePlayer, type FixturePlayer } from './fixtures/replay';

/**
 * App shell per the design mockups (main-*.html): `.app` grid with the main
 * column (topbar + `.work` panes area) and a fixed 388px copilot aside.
 *
 * The transcript wiring is still the crude Task 7 version (useLiveSession's
 * serialized lines) mapped into the presentational Task 8 pane components —
 * the real pane model (Task 10) and session controller (AIV-23) replace it.
 */

/**
 * CRUDE serialized→panes mapping (Task 7 bridge, replaced by Task 10's
 * usePaneModel): groups "Label: text" lines by label, one pane per label.
 */
export function panesFromSerialized(serialized: string): SpeakerPaneData[] {
  const panes = new Map<string, SpeakerPaneData>();
  if (!serialized) return [];
  serialized.split('\n').forEach((line, i) => {
    const sep = line.indexOf(': ');
    const name = sep > 0 ? line.slice(0, sep) : 'Speaker ?';
    const text = sep > 0 ? line.slice(sep + 2) : line;
    let pane = panes.get(name);
    if (!pane) {
      pane = { speakerId: name, name, accentIndex: panes.size + 1, lines: [] };
      panes.set(name, pane);
    }
    pane.lines.push({ id: `l${i}`, segments: [{ text }] });
  });
  return [...panes.values()];
}

/**
 * CRUDE `?source=fixture` bridge (Task 9): a LiveSession-shaped adapter over
 * the FixturePlayer so the shell renders the committed demo conversation
 * without a mic. Record = play, Stop = pause. Replaced by the AIV-23
 * SessionProvider, which consumes resolveSource() properly.
 * `?speed=` and `?instant=1` from resolveSource() are honored.
 */
function useFixtureSession(): LiveSession {
  const [state, setState] = useState<LiveState>('idle');
  const [serialized, setSerialized] = useState('');
  const [pendingLines, setPendingLines] = useState<string[]>([]);
  const playerRef = useRef<FixturePlayer | null>(null);

  const start = useCallback(async () => {
    if (playerRef.current && !playerRef.current.isDone()) {
      playerRef.current.play();
      setState('recording');
      return;
    }
    const { speed, instant } = resolveSource(window.location.search);
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    const refresh = () => {
      setSerialized(serializeForPrompt(store.getDeltas(), labels));
      setPendingLines(
        [...(playerRef.current?.partials().values() ?? [])].map((ws) =>
          ws.map((w) => w.text).join(' '),
        ),
      );
    };
    store.subscribe(refresh);
    labels.subscribe(refresh);
    const player = createFixturePlayer({ store, labels, speed, onEvent: refresh });
    playerRef.current = player;
    setState('recording');
    if (instant) player.instant();
    else player.play();
  }, []);

  const stop = useCallback(async () => {
    playerRef.current?.pause();
    setState('idle');
  }, []);

  // Auto-start on mount: `?source=fixture` is a mic-less demo — playback
  // begins immediately (Stop pauses, Record resumes).
  const active = resolveSource(window.location.search).source === 'fixture';
  useEffect(() => {
    if (active) void start();
  }, [active, start]);

  return { state, error: null, serialized, pendingLines, start, stop };
}

function Topbar({ session }: { session: LiveSession }) {
  return (
    <div className="topbar">
      <div className="brand">
        <div className="mark" aria-hidden="true">
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
          >
            <path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
            <path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v4" />
          </svg>
        </div>
        <span className="name">
          AI<b>Voice</b>
        </span>
      </div>
      <div className="spacer" />
      <div className="rec-cluster">
        <RecordButton session={session} />
      </div>
    </div>
  );
}

export default function App() {
  // Source is fixed for the page's lifetime (URL param), so both hooks run
  // unconditionally and we pick one — no conditional-hook hazard.
  const live = useLiveSession();
  const fixture = useFixtureSession();
  const session =
    resolveSource(window.location.search).source === 'fixture' ? fixture : live;
  const panes = panesFromSerialized(session.serialized);
  const recording = session.state === 'recording' || session.state === 'connecting';

  // Crude tail strip for in-flight PENDING partials (real TailStrip = Task 10).
  const tailSlot =
    session.pendingLines.length > 0 ? (
      <div className="tail" aria-label="Words awaiting speaker attribution">
        <span className="tail-label">
          attributing
          <span className="tail-dots">
            <i />
            <i />
            <i />
          </span>
        </span>
        <span className="pending">
          {session.pendingLines.map((line, i) => (
            <span className="w" key={i}>
              {line}{' '}
            </span>
          ))}
        </span>
      </div>
    ) : undefined;

  return (
    <div className="app">
      <div className="main">
        <Topbar session={session} />
        <PanesArea
          panes={panes}
          countText={
            panes.length > 0
              ? `${panes.length} discovered${recording ? ' · live' : ''}`
              : recording
                ? 'listening…'
                : 'no session'
          }
          emptyState={recording ? 'listening' : 'idle'}
          tailSlot={tailSlot}
        />
      </div>
      <aside className="sidebar" aria-label="Copilot sidebar">
        <CopilotSidebar />
      </aside>
    </div>
  );
}
