/**
 * Append-only transcript store (see docs/adr/0001).
 * The ONLY mutation is append(); corrections are new deltas, never edits.
 * Appended deltas are deep-frozen; the log is never spliced or reordered.
 * No reset(): restart = construct a NEW store via SessionProvider.
 */
import type { SpeakerAttribution, TranscriptWord } from '../vendor/types';

export type TranscriptDelta =
  | {
      seq: number;
      at: number;
      kind: 'turn-final';
      turnId: string;
      speakerId: string | null;
      attribution: SpeakerAttribution;
      text: string;
      words: TranscriptWord[];
      source?: 'mic' | 'tab'; // source: stretch, default 'mic'
    }
  | {
      seq: number;
      at: number;
      kind: 'speaker-correction';
      turnId: string;
      speakerId: string;
      wordRange?: { startMs: number; endMs: number };
    }
  | {
      seq: number;
      at: number;
      kind: 'text-correction'; // batch repair or vendor-refined final
      turnId: string;
      text: string;
      wordRange?: { startMs: number; endMs: number };
      /** 'batch-repair' (post-stop pass) or 'vendor-refinement' (vendor
       *  re-sent an already-final turn with corrected/formatted text). */
      origin: 'batch-repair' | 'vendor-refinement';
    };

// TypeScript's plain Omit collapses a discriminated union to its common keys,
// so we use the distributive form — semantically identical to the plan's
// `Omit<TranscriptDelta, 'seq' | 'at'>` but it preserves each variant.
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export interface TranscriptStore {
  append(d: DistributiveOmit<TranscriptDelta, 'seq' | 'at'>): TranscriptDelta; // ONLY mutation
  getDeltas(): readonly TranscriptDelta[]; // frozen entries, never spliced
  getDeltasSince(seq: number): readonly TranscriptDelta[];
  subscribe(fn: (d: TranscriptDelta) => void): () => void;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value as object)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

export function createTranscriptStore(initialDeltas?: TranscriptDelta[]): TranscriptStore {
  const deltas: TranscriptDelta[] = (initialDeltas ?? []).map((d) => deepFreeze({ ...d }));
  const subscribers = new Set<(d: TranscriptDelta) => void>();
  let nextSeq = deltas.length > 0 ? Math.max(...deltas.map((d) => d.seq)) + 1 : 0;

  return {
    append(d) {
      const delta = deepFreeze({ ...d, seq: nextSeq++, at: Date.now() } as TranscriptDelta);
      deltas.push(delta);
      for (const fn of subscribers) fn(delta);
      return delta;
    },
    getDeltas() {
      return deltas;
    },
    getDeltasSince(seq) {
      return deltas.filter((d) => d.seq > seq);
    },
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
  };
}
