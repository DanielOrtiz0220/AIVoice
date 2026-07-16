/**
 * SessionProvider (AIV-23, plan Task 19) — owns the session lifecycle and
 * exposes it via context to the panes, copilot, download button and record
 * button.
 *
 * Start (from idle/stopped/error — Restart IS Start, clean by construction):
 *   - constructs a NEW store + label map + partials map + audio buffer
 *     (docs/adr/0001: no reset() anywhere — restart builds new instances),
 *   - clears the autosave slot (stub until Task 20) and the repair notice,
 *   - mints sessionId/startedAt (the copilot remounts on the new sessionId,
 *     so its history starts empty),
 *   - starts the event source per resolveSource():
 *       live    → AssemblyAIAdapter + mic capture (or the ?input=fixture
 *                 paced-WAV shim for mic-less machines)
 *       replay  → ReplayAdapter over the committed recorded trace (no audio)
 *       fixture → FixturePlayer over the demo conversation (?speed,&instant)
 * Live: `final`/`speaker-correction` events append store deltas; identity
 *   events (speaker-merge/relabel) go to the label overlay — vendor merges
 *   route through the shared merge pipeline via `vendorMergeRef`.
 * Stop: ends capture + adapter, freezes durationMs, RETAINS store/labels/
 *   copilot; then (live, audio ≥ 5 s) runs the batch diarization repair
 *   fail-soft and surfaces the notice.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
  type MutableRefObject,
} from 'react';
import {
  startCapture,
  stopCapture,
  MicrophonePermissionError,
  type CaptureHandle,
} from '../audio/capture';
import { createSessionBuffer, type SessionBuffer } from '../audio/session-buffer';
import {
  requestTabAudio,
  startTabPipeline,
  tagTranscriptEvent,
  TabAudioUnavailableError,
  type StreamSource,
} from '../capture/two-stream';
import { AssemblyAIAdapter } from '../vendor/assemblyai';
import { ReplayAdapter, parseTrace } from '../vendor/replay';
import type { VendorAdapter, TranscriptEvent, TranscriptWord } from '../vendor/types';
import { resolveSource, type ResolvedSource } from '../vendor/selectSource';
import { mintAssemblyAIToken } from '../api/client';
import { createTranscriptStore, type TranscriptStore } from '../transcript/store';
import { createSpeakerLabelMap, type SpeakerLabelMap } from '../transcript/speakers';
import { createFixturePlayer, type FixturePlayer } from '../fixtures/replay';
import { runBatchRepair, MIN_REPAIR_AUDIO_MS, type RepairResult } from '../repair/batch-repair';
import {
  INITIAL_SESSION_STATE,
  applyTranscriptEvent,
  newSessionId,
  reduceSession,
  type SessionControllerEvent,
  type SessionControllerState,
  type SessionPhase,
} from './controller';
import {
  buildSessionDocument,
  restoreSessionDocument,
  type SessionDocumentV1,
} from './document';
import {
  clearAutosaveSlot,
  createSessionAutosave,
  readAutosaveSlot,
  type SessionAutosave,
} from './autosave';
import {
  migrateAutosaveSlotToLibrary,
  openSessionLibrary,
  type SessionLibraryHandle,
} from './persistence-idb';
import type { CopilotMessage } from '../copilot/types';
import twoSpeakerProposalRaw from '../../fixtures/recordings/two-speaker-proposal.json?raw';

/** Committed replay traces available to `?source=replay&trace=<name>`. */
const REPLAY_TRACES: Record<string, string> = {
  'two-speaker-proposal': twoSpeakerProposalRaw,
};

export interface SessionContextValue {
  phase: SessionPhase;
  /** Fresh per Start; null before the first session. */
  sessionId: string | null;
  startedAt: number | null;
  /** Frozen after Stop; null while idle/recording (timer derives live). */
  durationMs: number | null;
  error: string | null;
  /** NEW instances per session; null before the first Start. */
  store: TranscriptStore | null;
  labels: SpeakerLabelMap | null;
  /** In-flight PENDING partial turns (mutated in place — see `version`). */
  partials: ReadonlyMap<string, readonly TranscriptWord[]> | undefined;
  /** Bumped on every applied source event (partials mutate in place). */
  version: number;
  /** Batch-repair outcome from the last Stop (null until one runs). */
  repairNotice: RepairResult | null;
  /**
   * AIV-25 two-stream (Task 24, Chrome-only): "Capture remote call" toggle.
   * Set pre-start; read at Start. Toggling mid-session has no effect on the
   * running session (the UI disables the control while recording).
   */
  captureTab: boolean;
  setCaptureTab(enabled: boolean): void;
  /** Dismissible tab-capture notice (picker denied / share ended / error). */
  tabNotice: string | null;
  dismissTabNotice(): void;
  /** Resolved once per page load (?source / ?input / ?trace / ?speed / ?instant). */
  source: ResolvedSource;
  /**
   * Vendor `speaker-merge` routing: the app registers the AIV-19 merge
   * pipeline here so vendor merges get the ghost-collapse + toast treatment.
   * Unset → merges land directly in the label overlay.
   */
  vendorMergeRef: MutableRefObject<((fromId: string, intoId: string) => void) | null>;
  start(): Promise<void>;
  stop(): Promise<void>;
  /** AIV-24: autosaved session found at mount — drives the ResumePrompt. */
  pendingResume: SessionDocumentV1 | null;
  /** Exact restore of the autosaved slot into state 'stopped'. */
  resumeAutosave(): void;
  /** Clear the slot and stay on a fresh idle state. */
  discardAutosave(): void;
  /** Restore an imported document (tears down any live capture first). */
  importSession(doc: SessionDocumentV1): Promise<void>;
  /**
   * AIV-25 session library (IndexedDB): null while opening or when
   * IndexedDB is unavailable (private mode) — the UI disables the entry.
   * Every autosave write and Stop flush also lands the document here.
   */
  library: SessionLibraryHandle | null;
  /** true once the open attempt settled and IndexedDB was unavailable. */
  libraryUnavailable: boolean;
  /** Snapshot the current session as a SessionDocumentV1 (null if none). */
  exportDocument(): SessionDocumentV1 | null;
  /** Restored copilot history for the current session (null = start empty). */
  initialCopilotMessages: CopilotMessage[] | null;
  /** The copilot sidebar reports settled history here (feeds autosave). */
  onCopilotHistoryChange(messages: CopilotMessage[]): void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside <SessionProvider>');
  return ctx;
}

/**
 * Dev shim for mic-less machines (`?source=live&input=fixture`): pace
 * /fixture.wav (16 kHz mono s16le) through the adapter in 50 ms frames.
 * The rest of the pipeline (token mint → WS → parser → store) is identical.
 */
async function startFixtureInput(onFrame: (frame: Int16Array) => void): Promise<CaptureHandle> {
  const res = await fetch('/fixture.wav');
  if (!res.ok) throw new Error(`fixture fetch failed: ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const pcm = new Int16Array(bytes.buffer, 44); // skip 44-byte WAV header
  let offset = 0;
  const FRAME = 800;
  const timer = setInterval(() => {
    if (offset >= pcm.length) {
      onFrame(new Int16Array(FRAME)); // trailing silence so turns finalize
      return;
    }
    onFrame(pcm.subarray(offset, Math.min(offset + FRAME, pcm.length)));
    offset += FRAME;
  }, 50);
  return {
    contextSampleRate: 16000,
    async stop() {
      clearInterval(timer);
    },
  };
}

export function SessionProvider({ children }: { children: ReactNode }) {
  // Resolved ONCE per page load — the URL params are fixed for the page's
  // lifetime, matching the previous App bridge behavior.
  const [source] = useState<ResolvedSource>(() => resolveSource(window.location.search));

  const [state, setState] = useState<SessionControllerState>(INITIAL_SESSION_STATE);
  // Synchronous mirror: async flows (stop, adapter callbacks) need the
  // CURRENT phase, not the last-rendered one.
  const stateRef = useRef(state);
  const dispatch = useCallback((event: SessionControllerEvent) => {
    stateRef.current = reduceSession(stateRef.current, event);
    setState(stateRef.current);
  }, []);

  const [version, bumpVersion] = useReducer((x: number) => x + 1, 0);
  const [repairNotice, setRepairNotice] = useState<RepairResult | null>(null);

  // ---- AIV-25 two-stream (Task 24, Chrome-only) ----
  // "Capture remote call": read at Start (ref mirror — the toggle is set
  // pre-start; flipping it mid-session must not affect the running session).
  const [captureTab, setCaptureTabState] = useState(false);
  const captureTabRef = useRef(false);
  const setCaptureTab = useCallback((enabled: boolean) => {
    captureTabRef.current = enabled;
    setCaptureTabState(enabled);
  }, []);
  /** Dismissible notice: picker denied / share ended / tab stream error. */
  const [tabNotice, setTabNotice] = useState<string | null>(null);
  const dismissTabNotice = useCallback(() => setTabNotice(null), []);

  const storeRef = useRef<TranscriptStore | null>(null);
  const labelsRef = useRef<SpeakerLabelMap | null>(null);
  const partialsRef = useRef<Map<string, readonly TranscriptWord[]> | null>(null);
  const bufferRef = useRef<SessionBuffer | null>(null);
  const adapterRef = useRef<VendorAdapter | null>(null);
  const captureRef = useRef<CaptureHandle | null>(null);
  // AIV-25 two-stream: the TAB stream's own adapter (second socket, second
  // token mint) + worklet pipeline. Null in single-stream sessions.
  const tabAdapterRef = useRef<VendorAdapter | null>(null);
  const tabCaptureRef = useRef<CaptureHandle | null>(null);
  const playerRef = useRef<FixturePlayer | null>(null);
  const vendorMergeRef = useRef<((fromId: string, intoId: string) => void) | null>(null);

  // ---- AIV-24 persistence ----
  // Settled copilot history for the CURRENT session (reported by the sidebar
  // via onCopilotHistoryChange; seeded by resume/import).
  const copilotMessagesRef = useRef<CopilotMessage[]>([]);
  const [initialCopilotMessages, setInitialCopilotMessages] = useState<CopilotMessage[] | null>(
    null,
  );
  // Vendor recorded in the document metadata: set at Start from the source,
  // overridden by resume/import with the document's own vendor.
  const vendorRef = useRef<string>('assemblyai');
  // Autosaved slot found at mount → ResumePrompt. Fixture mode auto-starts
  // (demo), which would immediately invalidate the slot — no prompt there.
  const [pendingResume, setPendingResume] = useState<SessionDocumentV1 | null>(() =>
    source.source === 'fixture' ? null : readAutosaveSlot(),
  );

  // `?source=fixture` creates store + labels EAGERLY so consumers hold them
  // from the first render — instant playback dispatches events synchronously
  // inside the mount effect (same trick as the previous App bridge).
  if (source.source === 'fixture' && !storeRef.current) {
    storeRef.current = createTranscriptStore();
    labelsRef.current = createSpeakerLabelMap();
    partialsRef.current = new Map();
  }

  /** Snapshot the CURRENT session as a SessionDocumentV1 (null if none). */
  const buildDocument = useCallback((): SessionDocumentV1 | null => {
    const store = storeRef.current;
    const labels = labelsRef.current;
    const s = stateRef.current;
    if (!store || !labels || !s.sessionId || s.startedAt === null) return null;
    return buildSessionDocument({
      sessionId: s.sessionId,
      startedAt: s.startedAt,
      // Mid-recording autosaves compute a live duration; stop freezes it.
      durationMs: s.durationMs ?? Math.max(0, Date.now() - s.startedAt),
      vendor: vendorRef.current,
      deltas: store.getDeltas(),
      labels,
      messages: copilotMessagesRef.current,
    });
  }, []);

  // ---- AIV-25 session library (IndexedDB, additive to the slot) ----
  // Opened once on mount; null while opening OR when IndexedDB is
  // unavailable (private mode / storage blocked) — the UI disables the
  // library entry via libraryUnavailable. Fail-soft: autosave is unaffected.
  const [library, setLibrary] = useState<SessionLibraryHandle | null>(null);
  const [libraryUnavailable, setLibraryUnavailable] = useState(false);
  const libraryRef = useRef<SessionLibraryHandle | null>(null);
  useEffect(() => {
    let cancelled = false;
    void openSessionLibrary().then(async (handle) => {
      if (cancelled || !handle) {
        if (!cancelled) setLibraryUnavailable(true);
        handle?.close();
        return;
      }
      // One-time slot→IDB migration (the slot stays — crash resume).
      await migrateAutosaveSlotToLibrary(handle);
      libraryRef.current = handle;
      setLibrary(handle);
    });
    return () => {
      cancelled = true;
      libraryRef.current?.close();
      libraryRef.current = null;
    };
  }, []);

  // ONE autosave engine for the provider's lifetime (lazily created — the
  // document is built at write time, so it always sees the current session).
  const autosaveRef = useRef<SessionAutosave | null>(null);
  const detachAutosaveRef = useRef<(() => void) | null>(null);
  const ensureAutosave = useCallback((): SessionAutosave => {
    if (!autosaveRef.current) {
      autosaveRef.current = createSessionAutosave({
        getDocument: buildDocument,
        // AIV-25: every slot write (throttled + Stop flush) also lands the
        // same document in the library. Best-effort — a failed IDB write
        // never disturbs autosave.
        onWrite: (doc) => void libraryRef.current?.save(doc).catch(() => {}),
      });
    }
    return autosaveRef.current;
  }, [buildDocument]);

  /** (Re)subscribe the autosave to the CURRENT store + label overlay. */
  const attachAutosave = useCallback(
    (store: TranscriptStore, labels: SpeakerLabelMap) => {
      detachAutosaveRef.current?.();
      const autosave = ensureAutosave();
      const unsubStore = store.subscribe(() => autosave.markDirty());
      const unsubLabels = labels.subscribe(() => autosave.markDirty());
      detachAutosaveRef.current = () => {
        unsubStore();
        unsubLabels();
      };
    },
    [ensureAutosave],
  );

  useEffect(
    () => () => {
      detachAutosaveRef.current?.();
      autosaveRef.current?.dispose();
    },
    [],
  );

  /** Settled copilot history from the sidebar — part of the autosaved doc. */
  const onCopilotHistoryChange = useCallback(
    (messages: CopilotMessage[]) => {
      copilotMessagesRef.current = messages;
      autosaveRef.current?.markDirty();
    },
    [],
  );

  /**
   * Fresh per-session instances — restart is clean BY CONSTRUCTION.
   * `reuseInstances` keeps the existing store/labels/partials (the fixture
   * demo creates them eagerly at render time so consumers hold them from the
   * first render — see the render-time block above).
   */
  const constructSession = useCallback((opts?: { reuseInstances?: boolean }) => {
    if (!opts?.reuseInstances) {
      storeRef.current = createTranscriptStore();
      labelsRef.current = createSpeakerLabelMap();
      partialsRef.current = new Map();
    }
    bufferRef.current = createSessionBuffer();
    setRepairNotice(null);
    setTabNotice(null);
    // AIV-24: a new session invalidates the single autosave slot; the first
    // autosaved write of THIS session recreates it.
    clearAutosaveSlot();
    copilotMessagesRef.current = [];
    setInitialCopilotMessages(null);
    setPendingResume(null);
    // Non-null: just constructed above, or eagerly created at render time
    // (the fixture path is the only reuseInstances caller).
    attachAutosave(storeRef.current!, labelsRef.current!);
  }, [attachAutosave]);

  /**
   * AIV-24 exact restore (autosave resume / import): NEW instances seeded
   * verbatim from the document; the session lands in 'stopped'.
   */
  const applyRestore = useCallback(
    (doc: SessionDocumentV1) => {
      const restored = restoreSessionDocument(doc);
      storeRef.current = restored.store;
      labelsRef.current = restored.labels;
      partialsRef.current = new Map();
      bufferRef.current = null; // no audio for a restored session
      playerRef.current = null;
      setRepairNotice(null);
      vendorRef.current = doc.metadata.vendor;
      copilotMessagesRef.current = restored.messages;
      setInitialCopilotMessages(restored.messages);
      setPendingResume(null);
      attachAutosave(restored.store, restored.labels);
      dispatch({
        type: 'restore',
        sessionId: doc.metadata.sessionId,
        startedAt: doc.metadata.startedAt,
        durationMs: doc.metadata.durationMs,
      });
      bumpVersion();
    },
    [attachAutosave, dispatch],
  );

  /** ResumePrompt → Resume: restore the autosaved slot exactly. */
  const resumeAutosave = useCallback(() => {
    const doc = pendingResume;
    if (!doc) return;
    applyRestore(doc);
    // The slot already holds this document — keep it for the next reload.
  }, [pendingResume, applyRestore]);

  /** ResumePrompt → Discard: clear the slot, stay on the fresh idle state. */
  const discardAutosave = useCallback(() => {
    clearAutosaveSlot();
    setPendingResume(null);
  }, []);

  /** Tear down the TAB stream only — the mic path keeps running (AIV-25). */
  const teardownTab = useCallback(async () => {
    const capture = tabCaptureRef.current;
    tabCaptureRef.current = null;
    if (capture) await capture.stop().catch(() => {});
    const adapter = tabAdapterRef.current;
    tabAdapterRef.current = null;
    if (adapter) await adapter.disconnect().catch(() => {});
  }, []);

  /**
   * Best-effort teardown of EVERY active resource (fixture player, mic + tab
   * capture, both adapters). Used on fatal mic-stream errors (unexpected
   * socket close — frames would silently drop) and on provider unmount
   * (hot reload / test unmount must not leave the mic or sockets alive).
   */
  const teardownAll = useCallback(async () => {
    playerRef.current?.pause();
    const capture = captureRef.current;
    captureRef.current = null;
    if (capture) await capture.stop().catch(() => {});
    await stopCapture().catch(() => {});
    await teardownTab();
    const adapter = adapterRef.current;
    adapterRef.current = null;
    if (adapter) await adapter.disconnect().catch(() => {});
  }, [teardownTab]);

  // Major-6: provider unmount tears down active capture/adapters so hot
  // reload / test unmount / root unmount while recording never leaves the
  // mic or vendor sockets alive.
  useEffect(
    () => () => {
      void teardownAll();
    },
    [teardownAll],
  );

  /** Import: tear down any live capture, then restore + persist the doc. */
  const importSession = useCallback(
    async (doc: SessionDocumentV1): Promise<void> => {
      if (playerRef.current) {
        playerRef.current.pause();
        playerRef.current = null;
      }
      if (captureRef.current) {
        await captureRef.current.stop();
        captureRef.current = null;
      }
      await stopCapture();
      await teardownTab(); // AIV-25 two-stream: tab pipeline + adapter too
      const adapter = adapterRef.current;
      adapterRef.current = null;
      if (adapter) await adapter.disconnect().catch(() => {});
      applyRestore(doc);
      ensureAutosave().flush(); // imported session becomes the autosaved one
    },
    [applyRestore, ensureAutosave, teardownTab],
  );

  /**
   * Vendor `speaker-merge` routing: the AIV-19 merge pipeline when the app
   * registered one, plain overlay merge otherwise.
   */
  const routeVendorMerge = useCallback((fromId: string, intoId: string) => {
    const handler = vendorMergeRef.current;
    if (handler) handler(fromId, intoId);
    else labelsRef.current?.merge(fromId, intoId);
  }, []);

  /**
   * Vendor-event handler shared by the live, replay and tab adapters.
   * Without `stream` (single-stream sessions and replay) events apply
   * untagged — the legacy byte-identical store shape. With `stream`
   * (AIV-25 two-stream) events are TAGGED at ingest (mic:/tab: id prefixes
   * + wallclock offset onto the session timeline) and stamped with their
   * source. Lifecycle: only the MIC (or untagged) path drives phase
   * transitions; session closing/closed stays user-driven — a replay trace
   * that runs out keeps recording until Stop, like live silence. Tab errors
   * surface as a dismissible notice and tear down the tab stream while the
   * mic continues.
   */
  const makeAdapterHandler = useCallback(
    (stream?: { source: StreamSource; getOffsetMs: () => number }) =>
      (e: TranscriptEvent) => {
        const isTab = stream?.source === 'tab';
        if (e.type === 'session') {
          if (!isTab && e.state === 'open') dispatch({ type: 'open' });
          return;
        }
        if (e.type === 'error') {
          if (isTab) {
            // Tab-stream failures (including unexpected socket closes, which
            // the adapters surface as fatal errors) never kill the session:
            // notice + tab teardown, mic continues.
            setTabNotice(`Tab stream error: ${e.error.message} — continuing with microphone only.`);
            void teardownTab();
          } else {
            dispatch({ type: 'error', message: e.error.message, fatal: e.fatal });
            // Fatal mic-stream error (e.g. the vendor socket closed
            // unexpectedly — auth failure / network drop): frames would
            // silently drop, so tear everything down. Best-effort.
            if (e.fatal) void teardownAll();
          }
          return;
        }
        const store = storeRef.current;
        const labels = labelsRef.current;
        const partials = partialsRef.current;
        if (!store || !labels || !partials) return;
        const event = stream
          ? tagTranscriptEvent(e, { source: stream.source, offsetMs: stream.getOffsetMs() })
          : e;
        applyTranscriptEvent(event, {
          store,
          labels,
          partials,
          ...(stream ? { source: stream.source } : {}),
          onVendorMerge: routeVendorMerge,
        });
        bumpVersion();
      },
    [dispatch, teardownTab, teardownAll, routeVendorMerge],
  );

  const start = useCallback(async (): Promise<void> => {
    // Fixture demo path: Record after Stop RESUMES the same playback (the
    // pre-provider bridge behavior, kept for the ?source=fixture demo).
    if (source.source === 'fixture' && playerRef.current) {
      dispatch({ type: 'resume' });
      playerRef.current.play(); // no-op when done
      return;
    }
    const phase = stateRef.current.phase;
    if (phase !== 'idle' && phase !== 'stopped' && phase !== 'error') return;

    dispatch({ type: 'start', sessionId: newSessionId(), at: Date.now() });
    vendorRef.current =
      source.source === 'live' ? 'assemblyai' : source.source; // 'replay' | 'fixture'
    // Fixture first start: the eager render-time instances ARE this session's.
    constructSession({ reuseInstances: source.source === 'fixture' });

    if (source.source === 'fixture') {
      // Synchronous path (no awaits): instant playback must complete inside
      // the caller's act()/mount effect.
      const player = createFixturePlayer({
        store: storeRef.current!,
        labels: labelsRef.current!,
        speed: source.speed,
        onEvent: (e) => {
          if (e.type === 'partial') partialsRef.current?.set(e.turnId, e.words);
          if (e.type === 'final') partialsRef.current?.delete(e.turnId);
          bumpVersion();
        },
        handleMerge: routeVendorMerge,
      });
      playerRef.current = player;
      dispatch({ type: 'open' });
      if (source.instant) player.instant();
      else player.play();
      return;
    }

    if (source.source === 'replay') {
      const raw = REPLAY_TRACES[source.traceName];
      if (!raw) {
        dispatch({ type: 'error', message: `unknown replay trace: ${source.traceName}`, fatal: true });
        return;
      }
      const adapter = new ReplayAdapter(parseTrace(JSON.parse(raw)), {
        speed: source.speed,
        instant: source.instant,
      });
      adapterRef.current = adapter;
      adapter.onEvent(makeAdapterHandler());
      await adapter.connect(); // emits session open → phase recording
      return;
    }

    // live: real AssemblyAI socket + mic (or the paced-WAV input shim).
    // AIV-25 two-stream (Chrome-only): with "Capture remote call" on, acquire
    // tab audio FIRST (getDisplayMedia needs the Start click's transient user
    // activation — no long awaits before the picker), then run a SECOND
    // adapter (own socket, own single-use token mint) fed by the tab's own
    // worklet pipeline. Denied picker → mic-only + dismissible notice.
    let tabStream: MediaStream | null = null;
    if (captureTabRef.current) {
      setTabNotice(null);
      try {
        tabStream = await requestTabAudio();
      } catch (err) {
        tabStream = null;
        setTabNotice(
          err instanceof TabAudioUnavailableError
            ? 'The shared tab has no audio — check "Also share tab audio" in the picker. Continuing with microphone only.'
            : 'Tab capture was declined — continuing with microphone only.',
        );
      }
    }
    const sessionStartedAt = stateRef.current.startedAt ?? Date.now();
    const twoStream = tabStream !== null;

    const adapter = new AssemblyAIAdapter();
    adapterRef.current = adapter;
    // Single-stream sessions keep the legacy untagged path (no prefixes, no
    // source stamps — byte-identical store shape); two-stream sessions tag
    // BOTH streams so the shared label space never collides.
    let micEpoch = sessionStartedAt;
    adapter.onEvent(
      makeAdapterHandler(
        twoStream ? { source: 'mic', getOffsetMs: () => micEpoch - sessionStartedAt } : undefined,
      ),
    );
    try {
      await adapter.connect({
        sampleRate: 16000,
        encoding: 'pcm_s16le',
        getToken: mintAssemblyAIToken, // single-use temp token, minted per connect
      });
      micEpoch = Date.now(); // this stream's t=0 on the wallclock
      const onFrame = (frame: Int16Array) => {
        bufferRef.current?.append(frame); // tee for the batch repair pass (MIC ONLY)
        adapter.sendAudio(frame);
      };
      captureRef.current =
        source.audioInput === 'fixture'
          ? await startFixtureInput(onFrame)
          : await startCapture(onFrame);
    } catch (err) {
      adapterRef.current = null;
      await adapter.disconnect().catch(() => {});
      if (tabStream) for (const track of tabStream.getTracks()) track.stop();
      dispatch({
        type: 'error',
        message:
          err instanceof MicrophonePermissionError
            ? 'Microphone permission denied — allow mic access and try again.'
            : (err as Error).message,
        fatal: true,
      });
      return;
    }

    if (tabStream) {
      // Second stream: own adapter + own token mint + own worklet pipeline.
      // Fail-soft — a tab failure never kills the mic session.
      const tabAdapter = new AssemblyAIAdapter();
      tabAdapterRef.current = tabAdapter;
      let tabEpoch = Date.now();
      tabAdapter.onEvent(
        makeAdapterHandler({ source: 'tab', getOffsetMs: () => tabEpoch - sessionStartedAt }),
      );
      try {
        await tabAdapter.connect({
          sampleRate: 16000,
          encoding: 'pcm_s16le',
          getToken: mintAssemblyAIToken, // SECOND mint — temp tokens are single-use
        });
        tabEpoch = Date.now(); // this stream's t=0 on the wallclock
        tabCaptureRef.current = await startTabPipeline(
          tabStream,
          (frame) => tabAdapter.sendAudio(frame), // NOT teed — repair stays mic-only
          {
            onEnded: () => {
              // User hit Chrome's "Stop sharing" — mic continues.
              setTabNotice('Tab sharing ended — continuing with microphone only.');
              void teardownTab();
            },
          },
        );
      } catch (err) {
        tabAdapterRef.current = null;
        await tabAdapter.disconnect().catch(() => {});
        for (const track of tabStream.getTracks()) track.stop();
        setTabNotice(
          `Tab stream failed to start: ${(err as Error).message} — continuing with microphone only.`,
        );
      }
    }
  }, [
    source,
    dispatch,
    constructSession,
    makeAdapterHandler,
    routeVendorMerge,
    teardownTab,
  ]);

  const stop = useCallback(async (): Promise<void> => {
    const phase = stateRef.current.phase;
    if (phase !== 'connecting' && phase !== 'recording') return;
    dispatch({ type: 'stop-requested' });

    if (playerRef.current) {
      playerRef.current.pause();
      dispatch({ type: 'stopped', at: Date.now() });
      autosaveRef.current?.flush(); // AIV-24: Stop flushes the slot
      return;
    }

    await teardownTab(); // AIV-25 two-stream: tab pipeline + adapter first
    if (captureRef.current) {
      await captureRef.current.stop();
      captureRef.current = null;
    }
    await stopCapture();
    const adapter = adapterRef.current;
    adapterRef.current = null;
    if (adapter) await adapter.disconnect();
    dispatch({ type: 'stopped', at: Date.now() });
    autosaveRef.current?.flush(); // AIV-24: Stop flushes the slot

    // Batch diarization repair (AIV-25): with ≥ ~5 s of buffered audio,
    // re-transcribe via ElevenLabs Scribe v2 (server-side /api/repair) and
    // append corrective deltas. Fail-soft — errors become a notice, the
    // transcript is untouched.
    const buffer = bufferRef.current;
    const store = storeRef.current;
    if (buffer && store && buffer.durationMs() >= MIN_REPAIR_AUDIO_MS) {
      const result = await runBatchRepair({ wavBlob: buffer.toWavBlob(), store });
      setRepairNotice(result);
      bumpVersion();
    }
  }, [dispatch, teardownTab]);

  // `?source=fixture` is a mic-less demo: playback begins on mount
  // (Stop pauses, Record resumes) — kept from the pre-provider bridge.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (source.source !== 'fixture') return;
    if (!autoStarted.current) {
      autoStarted.current = true;
      void start();
    } else if (stateRef.current.phase === 'recording') {
      // StrictMode's simulated unmount ran the teardown cleanup (which
      // paused the player) — resume the demo playback on remount.
      playerRef.current?.play();
    }
  }, [source, start]);

  const value = useMemo<SessionContextValue>(
    () => ({
      phase: state.phase,
      sessionId: state.sessionId,
      startedAt: state.startedAt,
      durationMs: state.durationMs,
      error: state.error,
      store: storeRef.current,
      labels: labelsRef.current,
      partials:
        source.source === 'fixture'
          ? (playerRef.current?.partials() ?? partialsRef.current ?? undefined)
          : (partialsRef.current ?? undefined),
      version,
      repairNotice,
      captureTab,
      setCaptureTab,
      tabNotice,
      dismissTabNotice,
      source,
      vendorMergeRef,
      start,
      stop,
      pendingResume,
      resumeAutosave,
      discardAutosave,
      importSession,
      library,
      libraryUnavailable,
      exportDocument: buildDocument,
      initialCopilotMessages,
      onCopilotHistoryChange,
    }),
    [
      state,
      version,
      repairNotice,
      captureTab,
      setCaptureTab,
      tabNotice,
      dismissTabNotice,
      source,
      start,
      stop,
      pendingResume,
      resumeAutosave,
      discardAutosave,
      importSession,
      library,
      libraryUnavailable,
      buildDocument,
      initialCopilotMessages,
      onCopilotHistoryChange,
    ],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
