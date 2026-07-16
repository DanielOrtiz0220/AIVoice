/**
 * FixturePlayer (AIV-19 Task 9) — timed dispatch of a committed
 * `TranscriptEvent` script (./demo-conversation.ts) into the transcript
 * store + speaker label map, with `speed`, `instant()`, `pause()` and
 * `step()` controls.
 *
 * Event → state mapping mirrors the live wiring (applyTranscriptEvent in
 * src/session/controller.ts):
 *  - `final`              → store `turn-final` delta (attribution from words)
 *  - `speaker-correction` → store `speaker-correction` delta
 *  - `speaker-merge`      → labels.merge()   (overlay only, never a delta)
 *  - `speaker-relabel`    → labels.relabel() (overlay only, never a delta)
 *  - `partial`            → in-flight map only (NEVER touches the store —
 *                           PENDING alone must not create a pane)
 *  - `session` / `error`  → forwarded to `onEvent` subscribers only
 *
 * Activated via `?source=fixture` (src/vendor/selectSource.ts) — the
 * SessionProvider consumes `resolveSource()` and constructs this player.
 */
import type { TranscriptEvent, TranscriptWord } from '../vendor/types';
import type { TranscriptStore } from '../transcript/store';
import type { SpeakerLabelMap } from '../transcript/speakers';
import { demoConversation, type FixtureEntry } from './demo-conversation';

export interface FixturePlayerOptions {
  store: TranscriptStore;
  labels: SpeakerLabelMap;
  /** Script to play; defaults to the committed demo conversation. */
  entries?: readonly FixtureEntry[];
  /** Playback speed multiplier (2 = twice as fast). Default 1. */
  speed?: number;
  /** Called after each event is applied (session/error only surface here). */
  onEvent?: (e: TranscriptEvent) => void;
  /**
   * Vendor `speaker-merge` handler override (AIV-19 Task 11): when set,
   * merge events route HERE instead of `labels.merge()` directly, so vendor
   * merges share the manual-merge pipeline (ghost collapse + toast).
   */
  handleMerge?: (fromId: string, intoId: string) => void;
}

export interface FixturePlayer {
  /** Start (or resume) timed dispatch. No-op when already playing or done. */
  play(): void;
  /** Stop the clock; already-dispatched events stay applied. */
  pause(): void;
  /** Apply the next event immediately (works while paused). False when done. */
  step(): boolean;
  /** Apply ALL remaining events synchronously in order. */
  instant(): void;
  /** True once every entry has been dispatched. */
  isDone(): boolean;
  /** True while the timed clock is running. */
  isPlaying(): boolean;
  /** Number of entries dispatched so far. */
  position(): number;
  /** Current in-flight PENDING partial turns, arrival order (turnId → words). */
  partials(): ReadonlyMap<string, readonly TranscriptWord[]>;
}

export function createFixturePlayer(opts: FixturePlayerOptions): FixturePlayer {
  const { store, labels, onEvent } = opts;
  const entries = opts.entries ?? demoConversation;
  const speed = opts.speed && opts.speed > 0 ? opts.speed : 1;

  let index = 0;
  let playing = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const partials = new Map<string, readonly TranscriptWord[]>();

  function apply(event: TranscriptEvent): void {
    switch (event.type) {
      case 'partial':
        // In-flight only: PENDING words never touch the append-only store,
        // so a pane can never appear from a partial alone.
        partials.set(event.turnId, event.words);
        break;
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
        });
        // Register the speaker in first-appearance order (deterministic
        // "Speaker N" numbering regardless of when rendering first asks).
        if (attribution === 'FINALIZED' && first?.speakerId) labels.labelFor(first.speakerId);
        break;
      }
      case 'speaker-correction': {
        const first = event.words.find((w) => w.speakerId !== null);
        if (first?.speakerId) {
          store.append({
            kind: 'speaker-correction',
            turnId: event.turnId,
            speakerId: first.speakerId,
          });
          labels.labelFor(first.speakerId);
        }
        break;
      }
      case 'text-correction':
        // Vendor-refined final text: folds in place downstream, position/
        // speaker unchanged (mirrors applyTranscriptEvent in the controller).
        store.append({
          kind: 'text-correction',
          turnId: event.turnId,
          text: event.text,
          origin: 'vendor-refinement',
        });
        break;
      // Identity events → label-map overlay only (never store deltas).
      case 'speaker-merge':
        if (opts.handleMerge) opts.handleMerge(event.fromId, event.intoId);
        else labels.merge(event.fromId, event.intoId);
        break;
      case 'speaker-relabel':
        labels.relabel(event.fromId, event.toId);
        break;
      case 'session':
      case 'error':
        break; // surfaced via onEvent only
    }
    onEvent?.(event);
  }

  function dispatchNext(): boolean {
    if (index >= entries.length) return false;
    apply(entries[index].event);
    index += 1;
    return true;
  }

  function clearTimer(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function scheduleNext(): void {
    if (index >= entries.length) {
      playing = false;
      return;
    }
    const prevAt = index === 0 ? 0 : entries[index - 1].atMs;
    const delay = Math.max(0, (entries[index].atMs - prevAt) / speed);
    timer = setTimeout(() => {
      timer = null;
      dispatchNext();
      scheduleNext();
    }, delay);
  }

  return {
    play() {
      if (playing || index >= entries.length) return;
      playing = true;
      scheduleNext();
    },
    pause() {
      playing = false;
      clearTimer();
    },
    step() {
      // Manual stepping pauses the clock so timed + manual dispatch never race.
      playing = false;
      clearTimer();
      return dispatchNext();
    },
    instant() {
      playing = false;
      clearTimer();
      while (dispatchNext()) {
        /* drain */
      }
    },
    isDone() {
      return index >= entries.length;
    },
    isPlaying() {
      return playing;
    },
    position() {
      return index;
    },
    partials() {
      return partials;
    },
  };
}
