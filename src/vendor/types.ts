/**
 * Shared vendor-adapter contracts (pinned — see docs/adr/0002).
 * Every vendor adapter (AssemblyAI, Replay, Soniox, Speechmatics) emits this
 * exact event union; all consumers (store wiring, panes, copilot) read it.
 */

export type SpeakerAttribution = 'PENDING' | 'FINALIZED';

export interface TranscriptWord {
  text: string;
  speakerId: string | null; // null while PENDING with no estimate
  attribution: SpeakerAttribution;
  startMs: number;
  endMs: number; // offsets from stream start
  confidence?: number;
  language?: string; // BCP-47 when vendor reports per-word language
}

export type TranscriptEvent =
  | { type: 'partial'; turnId: string; words: TranscriptWord[] }
  | { type: 'final'; turnId: string; words: TranscriptWord[]; text: string }
  | { type: 'speaker-correction'; turnId: string; words: TranscriptWord[] }
  /** Vendor re-sent an already-final turn with REFINED TEXT (formatting /
   *  corrected words) — folds in place like a batch-repair text-correction. */
  | { type: 'text-correction'; turnId: string; words: TranscriptWord[]; text: string }
  | { type: 'speaker-merge'; fromId: string; intoId: string } // vendor collapses two ids into one
  | { type: 'speaker-relabel'; fromId: string; toId: string } // vendor retires an id in favor of another
  | { type: 'session'; state: 'connecting' | 'open' | 'closing' | 'closed'; sessionId?: string }
  | { type: 'error'; error: Error; fatal: boolean };
// speaker-merge / speaker-relabel are IDENTITY events: session wiring maps them to
// SpeakerLabelMap.merge()/relabel (overlay) — they never append store deltas. Word-level
// re-attribution stays `speaker-correction` (a store delta). AssemblyAI has no native
// merge message: its adapter SYNTHESIZES `speaker-merge` when it observes wholesale
// re-attribution of one speaker's words to another; the AIV-19 fixture and ReplayAdapter
// emit them directly.

/**
 * Human-readable description of an UNEXPECTED WebSocket close (auth failure,
 * network drop, vendor policy close like 1008) — adapters surface these as
 * fatal `error` events instead of a silent `session closed`, so the UI never
 * stays "recording" while audio frames drop on the floor.
 */
export function describeUnexpectedClose(
  vendor: string,
  ev: { code?: number; reason?: string; wasClean?: boolean },
): string {
  const reason = ev.reason ? `: ${ev.reason}` : '';
  const clean = ev.wasClean === false ? ' (unclean)' : '';
  return `${vendor} connection closed unexpectedly (code ${ev.code ?? 'unknown'}${reason})${clean}`;
}

export interface VendorAdapterConfig {
  sampleRate: 16000;
  encoding: 'pcm_s16le';
  getToken: () => Promise<string>;
}

export interface VendorAdapter {
  readonly vendorName: string;
  connect(config: VendorAdapterConfig): Promise<void>;
  disconnect(): Promise<void>;
  sendAudio(frame: Int16Array): void;
  onEvent(handler: (e: TranscriptEvent) => void): () => void;
}
