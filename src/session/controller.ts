/**
 * Session controller (AIV-23, plan Task 19) — the PURE core behind
 * SessionProvider:
 *
 *  1. `reduceSession` — the lifecycle state machine
 *     `idle → connecting → recording → stopping → stopped → (start again)`.
 *     Start mints a fresh sessionId/startedAt and clears any frozen duration;
 *     Stop freezes `durationMs`; Restart from `stopped` is just Start (clean
 *     by construction — the provider builds NEW store/labels/buffer
 *     instances, per docs/adr/0001 there is no reset()).
 *  2. `applyTranscriptEvent` — the single event→state mapping shared by the
 *     live (AssemblyAI) and replay adapters, mirroring the FixturePlayer:
 *     `final`/`speaker-correction` append store deltas; identity events
 *     (`speaker-merge`/`speaker-relabel`) go to the label-map overlay only;
 *     `partial` lives in the in-flight map and NEVER touches the store.
 *
 * Everything here is framework-free and synchronous; SessionProvider owns
 * the async wiring (capture, adapter, batch repair).
 */
import type { TranscriptEvent, TranscriptWord } from '../vendor/types';
import type { TranscriptStore } from '../transcript/store';
import type { SpeakerLabelMap } from '../transcript/speakers';

export type SessionPhase =
  | 'idle'
  | 'connecting'
  | 'recording'
  | 'stopping'
  | 'stopped'
  | 'error';

export interface SessionControllerState {
  phase: SessionPhase;
  /** Fresh per Start (never reused across restarts). */
  sessionId: string | null;
  /** Epoch ms of the current/last session's Start. */
  startedAt: number | null;
  /** Frozen at Stop; null while idle/recording. */
  durationMs: number | null;
  /** Last (fatal or non-fatal) error message. */
  error: string | null;
}

export const INITIAL_SESSION_STATE: SessionControllerState = {
  phase: 'idle',
  sessionId: null,
  startedAt: null,
  durationMs: null,
  error: null,
};

export type SessionControllerEvent =
  | { type: 'start'; sessionId: string; at: number }
  | { type: 'open' } // vendor session established
  | { type: 'stop-requested' }
  | { type: 'stopped'; at: number }
  /** Fixture-only demo path: un-pause the SAME session (no new store). */
  | { type: 'resume' }
  /** AIV-24 restore (autosave resume / import): land directly in 'stopped'. */
  | { type: 'restore'; sessionId: string; startedAt: number; durationMs: number }
  | { type: 'error'; message: string; fatal: boolean };

/** Phases from which Start is legal (Restart = Start from stopped/error). */
const STARTABLE: readonly SessionPhase[] = ['idle', 'stopped', 'error'];

/** Pure lifecycle reducer. Illegal transitions are no-ops (state returned). */
export function reduceSession(
  state: SessionControllerState,
  event: SessionControllerEvent,
): SessionControllerState {
  switch (event.type) {
    case 'start':
      if (!STARTABLE.includes(state.phase)) return state;
      return {
        phase: 'connecting',
        sessionId: event.sessionId,
        startedAt: event.at,
        durationMs: null,
        error: null,
      };
    case 'open':
      return state.phase === 'connecting' ? { ...state, phase: 'recording' } : state;
    case 'stop-requested':
      return state.phase === 'connecting' || state.phase === 'recording'
        ? { ...state, phase: 'stopping' }
        : state;
    case 'stopped':
      if (state.phase !== 'stopping') return state;
      return {
        ...state,
        phase: 'stopped',
        durationMs: Math.max(0, event.at - (state.startedAt ?? event.at)),
      };
    case 'resume':
      return state.phase === 'stopped'
        ? { ...state, phase: 'recording', durationMs: null }
        : state;
    case 'restore':
      // AIV-24: restored sessions land directly in 'stopped' — the provider
      // tears down any live capture before dispatching (import overwrite).
      return {
        phase: 'stopped',
        sessionId: event.sessionId,
        startedAt: event.startedAt,
        durationMs: event.durationMs,
        error: null,
      };
    case 'error':
      if (!event.fatal) return { ...state, error: event.message };
      return { ...state, phase: 'error', error: event.message };
  }
}

/** Timer value: frozen duration after stop, live elapsed while running, 0 idle. */
export function elapsedMs(
  state: Pick<SessionControllerState, 'phase' | 'startedAt' | 'durationMs'>,
  now: number,
): number {
  if (state.durationMs !== null) return state.durationMs;
  if (state.startedAt === null) return 0;
  const running =
    state.phase === 'connecting' || state.phase === 'recording' || state.phase === 'stopping';
  return running ? Math.max(0, now - state.startedAt) : 0;
}

/** "00:00" / "12:47" — the topbar timer format (mm:ss, 2-digit minutes). */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** Fresh session id (crypto.randomUUID with a non-secure fallback). */
export function newSessionId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// ---- vendor event → session state mapping -----------------------------------

export interface SessionWiring {
  store: TranscriptStore;
  labels: SpeakerLabelMap;
  /** In-flight PENDING partial turns (turnId → words), mutated in place. */
  partials: Map<string, readonly TranscriptWord[]>;
  /**
   * Vendor `speaker-merge` routing (AIV-19 merge pipeline: ghost + toast).
   * Absent → labels.merge() directly.
   */
  onVendorMerge?: (fromId: string, intoId: string) => void;
  /**
   * Capture-source stamp for turn-final deltas (AIV-25 two-stream sessions
   * stamp 'mic'/'tab'). Absent → the delta carries no stamp (legacy
   * single-stream shape, read as mic).
   */
  source?: 'mic' | 'tab';
}

/**
 * Apply one transcript-affecting vendor event. Mirrors the FixturePlayer's
 * mapping exactly (src/fixtures/replay.ts) so live, replay and fixture
 * sources produce identical store/label state. `session`/`error` envelope
 * events are NOT handled here — the provider maps them to lifecycle events.
 *
 * Returns true when visible state changed (store/labels/partials).
 */
export function applyTranscriptEvent(event: TranscriptEvent, wiring: SessionWiring): boolean {
  const { store, labels, partials } = wiring;
  switch (event.type) {
    case 'partial':
      // In-flight only: PENDING words never touch the append-only store,
      // so a pane can never appear from a partial alone.
      partials.set(event.turnId, event.words);
      return true;
    case 'final': {
      partials.delete(event.turnId);
      const first = event.words.find((w) => w.speakerId !== null);
      const attribution =
        first && event.words.every((w) => w.attribution === 'FINALIZED')
          ? 'FINALIZED'
          : 'PENDING';
      store.append({
        kind: 'turn-final',
        turnId: event.turnId,
        speakerId: attribution === 'FINALIZED' ? (first?.speakerId ?? null) : null,
        attribution,
        text: event.text,
        words: event.words,
        ...(wiring.source ? { source: wiring.source } : {}),
      });
      // Register the speaker in first-appearance order (deterministic
      // "Speaker N" numbering regardless of when rendering first asks).
      if (attribution === 'FINALIZED' && first?.speakerId) labels.labelFor(first.speakerId);
      return true;
    }
    case 'speaker-correction': {
      const first = event.words.find((w) => w.speakerId !== null);
      if (!first?.speakerId) return false;
      store.append({
        kind: 'speaker-correction',
        turnId: event.turnId,
        speakerId: first.speakerId,
      });
      labels.labelFor(first.speakerId);
      return true;
    }
    case 'text-correction':
      // Vendor re-sent an already-final turn with refined text (formatting /
      // corrected words): folds in place downstream exactly like a
      // batch-repair text-correction, position/speaker unchanged.
      store.append({
        kind: 'text-correction',
        turnId: event.turnId,
        text: event.text,
        origin: 'vendor-refinement',
      });
      return true;
    // Identity events → label-map overlay only (never store deltas).
    case 'speaker-merge':
      if (wiring.onVendorMerge) wiring.onVendorMerge(event.fromId, event.intoId);
      else labels.merge(event.fromId, event.intoId);
      return true;
    case 'speaker-relabel':
      labels.relabel(event.fromId, event.toId);
      return true;
    case 'session':
    case 'error':
      return false; // lifecycle envelope — handled by the provider
  }
}
