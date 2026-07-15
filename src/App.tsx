import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import RecordButton from './components/RecordButton';
import CopilotSidebar from './components/CopilotSidebar';
import PanesArea from './panes/PanesArea';
import TailStrip from './panes/TailStrip';
import MergeToast from './panes/MergeToast';
import { useMergePipeline, type MergePipeline } from './panes/useMergePipeline';
import type { SpeakerPaneData } from './panes/SpeakerPane';
import { usePaneModel, EMPTY_PANE_MODEL } from './panes/usePaneModel';
import { useLiveSession, type LiveSession, type LiveState } from './live/useLiveSession';
import { resolveSource } from './vendor/selectSource';
import { createTranscriptStore, type TranscriptStore } from './transcript/store';
import { createSpeakerLabelMap, type SpeakerLabelMap } from './transcript/speakers';
import type { TranscriptWord } from './vendor/types';
import { createFixturePlayer, type FixturePlayer } from './fixtures/replay';

/**
 * App shell per the design mockups (main-*.html): `.app` grid with the main
 * column (topbar + `.work` panes area) and a fixed 388px copilot aside.
 *
 * `?source=fixture` drives the REAL pane model (Task 10's usePaneModel over
 * the store + label map): panes appear on first FINALIZED word, PENDING
 * material renders in the tail strip, merges/relabels fold through the
 * label-map overlay. The live path still uses the crude Task 7 serialized
 * bridge until the AIV-23 SessionProvider lands.
 */

/**
 * CRUDE serialized→panes mapping (Task 7 bridge, live path only — replaced
 * by the AIV-23 SessionProvider): groups "Label: text" lines by label.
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
 * `?source=fixture` session (Tasks 9/10): plays the committed demo
 * conversation into a real store + label map and exposes them for the pane
 * model. Record = play, Stop = pause. Honors `?speed=` and `?instant=1`.
 * Replaced by the AIV-23 SessionProvider, which consumes resolveSource()
 * for all three sources.
 */
export interface FixtureSession {
  session: LiveSession;
  store: TranscriptStore | null;
  labels: SpeakerLabelMap | null;
  partials?: ReadonlyMap<string, readonly TranscriptWord[]>;
  /** Bumped on every applied fixture event (partials mutate in place). */
  version: number;
}

function useFixtureSession(
  /** Vendor `speaker-merge` events route here (shared merge pipeline). */
  handleMergeRef: React.MutableRefObject<((fromId: string, intoId: string) => void) | null>,
): FixtureSession {
  const [state, setState] = useState<LiveState>('idle');
  const [version, bump] = useReducer((x: number) => x + 1, 0);
  const playerRef = useRef<FixturePlayer | null>(null);
  // Store + labels are created EAGERLY so consumers (pane model, merge
  // pipeline) hold them from the first render — instant playback dispatches
  // events synchronously inside the mount effect.
  const active = resolveSource(window.location.search).source === 'fixture';
  const storeRef = useRef<TranscriptStore | null>(null);
  const labelsRef = useRef<SpeakerLabelMap | null>(null);
  if (active && !storeRef.current) {
    storeRef.current = createTranscriptStore();
    labelsRef.current = createSpeakerLabelMap();
  }

  const start = useCallback(async () => {
    if (playerRef.current) {
      playerRef.current.play(); // resume (no-op when done)
      setState('recording');
      return;
    }
    const { speed, instant } = resolveSource(window.location.search);
    const player = createFixturePlayer({
      store: storeRef.current!,
      labels: labelsRef.current!,
      speed,
      onEvent: () => bump(),
      handleMerge: (fromId, intoId) => {
        const handler = handleMergeRef.current;
        if (handler) handler(fromId, intoId);
        else labelsRef.current!.merge(fromId, intoId);
      },
    });
    playerRef.current = player;
    setState('recording');
    if (instant) player.instant();
    else player.play();
  }, [handleMergeRef]);

  const stop = useCallback(async () => {
    playerRef.current?.pause();
    setState('idle');
  }, []);

  // Auto-start on mount: `?source=fixture` is a mic-less demo — playback
  // begins immediately (Stop pauses, Record resumes).
  useEffect(() => {
    if (active) void start();
  }, [active, start]);

  return {
    session: { state, error: null, serialized: '', pendingLines: [], start, stop },
    store: storeRef.current,
    labels: labelsRef.current,
    partials: playerRef.current?.partials(),
    version,
  };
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
  const isFixture = resolveSource(window.location.search).source === 'fixture';
  const live = useLiveSession();
  // Vendor merges dispatched by the FixturePlayer route into the merge
  // pipeline created below (ref breaks the hook-order cycle).
  const handleMergeRef = useRef<((fromId: string, intoId: string) => void) | null>(null);
  const fixture = useFixtureSession(handleMergeRef);
  const session = isFixture ? fixture.session : live;
  const recording = session.state === 'recording' || session.state === 'connecting';

  // ONE merge pipeline for vendor + manual merges (Task 11).
  const merges: MergePipeline = useMergePipeline(fixture.labels);
  handleMergeRef.current = (fromId, intoId) => merges.requestMerge(fromId, intoId, { manual: false });

  // Real pane model (Task 10) over the fixture's store + label map.
  const fixtureModel = usePaneModel({
    store: fixture.store,
    labels: fixture.labels,
    partials: fixture.partials,
    version: fixture.version,
  });
  const model = isFixture ? fixtureModel : EMPTY_PANE_MODEL;

  // Live path: crude serialized bridge until AIV-23.
  const panes = isFixture ? model.panes : panesFromSerialized(live.serialized);

  const tailSlot = isFixture ? (
    model.tail.length > 0 ? <TailStrip words={model.tail} /> : undefined
  ) : live.pendingLines.length > 0 ? (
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
        {live.pendingLines.map((line, i) => (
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
          interactions={
            isFixture && fixture.labels
              ? {
                  onRename: (speakerId, label) => fixture.labels!.rename(speakerId, label),
                  onMergeInto: (fromId, intoId) =>
                    merges.requestMerge(fromId, intoId, { manual: true }),
                }
              : undefined
          }
          ghostingIds={merges.ghostingIds}
          toastSlot={
            merges.toasts.length > 0
              ? merges.toasts.map((toast) => (
                  <MergeToast
                    key={toast.id}
                    toast={toast}
                    onUndo={merges.undo}
                    onDismiss={merges.dismiss}
                  />
                ))
              : undefined
          }
        />
      </div>
      <aside className="sidebar" aria-label="Copilot sidebar">
        <CopilotSidebar />
      </aside>
    </div>
  );
}
