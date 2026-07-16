/**
 * AssemblyAI Universal-3.5 Pro streaming adapter (v3 WebSocket API).
 *
 * EVERYTHING vendor-specific lives in this file: URL/query parameter names,
 * the v3 `Turn` message shape, the vendor's PENDING speaker sentinel, and the
 * synthesis of `speaker-merge` identity events (AssemblyAI has no native
 * merge message). Live-account discrepancies are fixed here and recorded in
 * the README ("Live wire findings"), never leaked to consumers.
 */
import {
  describeUnexpectedClose,
  type SpeakerAttribution,
  type TranscriptEvent,
  type TranscriptWord,
  type VendorAdapter,
  type VendorAdapterConfig,
} from './types';

// ---- Wire constants (verify-live items — see README "Live wire findings") --

const WS_BASE = 'wss://streaming.assemblyai.com/v3/ws';

/**
 * `speech_model` query param value. Ticket name: "Universal-3.5 Pro".
 * VERIFIED LIVE 2026-07-15: the account accepts `universal-3-5-pro` (dashes,
 * not dots). Sending an invalid value returns error_code 3006 listing the
 * valid ones: universal-streaming-english, universal-streaming-multilingual,
 * whisper-rt, u3-rt-pro, u3-rt-pro-beta-1, u3-rt-agent, universal-3-5-pro.
 */
export const SPEECH_MODEL = 'universal-3-5-pro';

/**
 * Vendor sentinel(s) meaning "diarization has not committed this word yet".
 * Mapped to `attribution: 'PENDING'`. Kept as a set because the beta docs
 * and the ticket disagree on casing; the live check pins the real one.
 */
const PENDING_SENTINELS = new Set(['PENDING', 'pending', 'UNKNOWN', 'unknown', '?']);

// ---- v3 message shapes ------------------------------------------------------

export interface AAIWord {
  text: string;
  start: number; // ms from stream start
  end: number;
  confidence?: number;
  word_is_final?: boolean;
  /** Per-word speaker field (verify-live: field name + sentinel). */
  speaker?: string | null;
  language?: string;
}

export interface AAITurnMessage {
  type: 'Turn';
  turn_order: number;
  transcript: string;
  end_of_turn: boolean;
  turn_is_formatted?: boolean;
  words: AAIWord[];
}

export interface AAIBeginMessage {
  type: 'Begin';
  id: string;
  expires_at?: number;
}

export interface AAITerminationMessage {
  type: 'Termination';
  audio_duration_seconds?: number;
  session_duration_seconds?: number;
}

export type AAIMessage = AAITurnMessage | AAIBeginMessage | AAITerminationMessage;

// ---- Pure parser: v3 messages → TranscriptEvents ---------------------------

function mapWord(w: AAIWord): TranscriptWord {
  const raw = w.speaker;
  const pending = raw == null || PENDING_SENTINELS.has(raw);
  const attribution: SpeakerAttribution = pending ? 'PENDING' : 'FINALIZED';
  return {
    text: w.text,
    speakerId: pending ? null : raw,
    attribution,
    startMs: w.start,
    endMs: w.end,
    ...(w.confidence !== undefined ? { confidence: w.confidence } : {}),
    ...(w.language !== undefined ? { language: w.language } : {}),
  };
}

function turnIdFor(turnOrder: number): string {
  return `turn_${turnOrder}`;
}

/**
 * Stateful translator from v3 messages to the shared TranscriptEvent union.
 * Pure with respect to I/O (no sockets) so it is unit-testable with
 * fabricated fixtures.
 *
 * Behavior:
 * - Turn with end_of_turn:false → `partial` (consumers replace per turnId).
 * - Turn with end_of_turn:true (first time) → `final`.
 * - A later Turn for an ALREADY-final turnId whose speaker attribution
 *   changed → `speaker-correction`.
 * - A later Turn for an ALREADY-final turnId whose TEXT changed (formatted /
 *   corrected transcript, added/removed/reworded words) → `text-correction`
 *   (folds in place downstream, like a batch-repair correction). Both events
 *   are emitted when speaker AND text changed.
 * - If a correction wholesale re-attributes a speaker (no finalized words
 *   remain on the old id, all moved to one other id) → additionally
 *   SYNTHESIZES a `speaker-merge` identity event (AssemblyAI has no native
 *   merge message).
 */
export class AssemblyAITurnParser {
  /** turnId → last finalized words + text (for correction diffing). */
  private finalized = new Map<string, { words: TranscriptWord[]; text: string }>();
  /** speaker-merges already synthesized (avoid duplicates). */
  private synthesizedMerges = new Set<string>();

  handleMessage(msg: AAIMessage): TranscriptEvent[] {
    if (msg.type === 'Begin') {
      return [{ type: 'session', state: 'open', sessionId: msg.id }];
    }
    if (msg.type === 'Termination') {
      return [{ type: 'session', state: 'closed' }];
    }
    if (msg.type !== 'Turn') return [];

    const turnId = turnIdFor(msg.turn_order);
    const words = msg.words.map(mapWord);

    if (!msg.end_of_turn) {
      // In-flight turn. If it was already finalized this would be unusual;
      // treat it as a partial anyway (replace-per-turnId semantics).
      return [{ type: 'partial', turnId, words }];
    }

    const prior = this.finalized.get(turnId);
    if (!prior) {
      this.finalized.set(turnId, { words, text: msg.transcript });
      return [{ type: 'final', turnId, words, text: msg.transcript }];
    }

    // Already final: did the text (formatted/corrected/reshaped word list)
    // or the speaker attribution change? Emit BOTH corrections when both
    // changed — text folds in place, attribution moves the turn.
    const events: TranscriptEvent[] = [];
    if (textChanged(prior, { words, text: msg.transcript })) {
      events.push({ type: 'text-correction', turnId, words, text: msg.transcript });
    }
    const speakerMoved = attributionChanged(prior.words, words);
    this.finalized.set(turnId, { words, text: msg.transcript });
    if (!speakerMoved) return events;

    events.push({ type: 'speaker-correction', turnId, words });
    const merge = this.detectWholesaleMerge(prior.words, words);
    if (merge) events.push(merge);
    return events;
  }

  /**
   * Wholesale re-attribution detection: every finalized word previously on
   * `fromId` (across ALL finalized turns) now sits on a single other id.
   */
  private detectWholesaleMerge(
    prior: TranscriptWord[],
    current: TranscriptWord[],
  ): TranscriptEvent | null {
    // Which speakers lost words in this correction, and to whom?
    const movedTo = new Map<string, Set<string>>(); // fromId → set of intoIds
    for (let i = 0; i < Math.min(prior.length, current.length); i++) {
      const from = prior[i].speakerId;
      const into = current[i].speakerId;
      if (from !== null && into !== null && from !== into) {
        if (!movedTo.has(from)) movedTo.set(from, new Set());
        movedTo.get(from)!.add(into);
      }
    }

    for (const [fromId, intoIds] of movedTo) {
      if (intoIds.size !== 1) continue;
      const intoId = [...intoIds][0];
      // Any finalized words still attributed to fromId anywhere?
      let remaining = 0;
      for (const { words } of this.finalized.values()) {
        for (const w of words) if (w.speakerId === fromId) remaining++;
      }
      if (remaining > 0) continue;
      const key = `${fromId}→${intoId}`;
      if (this.synthesizedMerges.has(key)) continue;
      this.synthesizedMerges.add(key);
      return { type: 'speaker-merge', fromId, intoId };
    }
    return null;
  }
}

/**
 * Text/word-shape change on a re-sent final turn: transcript text differs,
 * the word count changed (added/removed words), or any aligned word's text
 * differs. Timestamp-only jitter is intentionally ignored (no visible change).
 */
function textChanged(
  prior: { words: TranscriptWord[]; text: string },
  current: { words: TranscriptWord[]; text: string },
): boolean {
  if (prior.text !== current.text) return true;
  if (prior.words.length !== current.words.length) return true;
  return prior.words.some((w, i) => w.text !== current.words[i].text);
}

function attributionChanged(prior: TranscriptWord[], current: TranscriptWord[]): boolean {
  if (prior.length !== current.length) {
    // Word list changed shape — compare what we can; treat as changed only
    // if any aligned word moved speaker or resolved PENDING.
    const n = Math.min(prior.length, current.length);
    for (let i = 0; i < n; i++) {
      if (
        prior[i].speakerId !== current[i].speakerId ||
        prior[i].attribution !== current[i].attribution
      ) {
        return true;
      }
    }
    return false;
  }
  return prior.some(
    (w, i) => w.speakerId !== current[i].speakerId || w.attribution !== current[i].attribution,
  );
}

// ---- Adapter ----------------------------------------------------------------

export interface AssemblyAIAdapterOptions {
  /** Override the speech_model query param (live-verification harness only). */
  speechModel?: string;
  /** Omit diarization params entirely (live-verification harness only). */
  omitDiarizationParams?: boolean;
}

export class AssemblyAIAdapter implements VendorAdapter {
  readonly vendorName = 'assemblyai';
  private ws: WebSocket | null = null;
  private handlers = new Set<(e: TranscriptEvent) => void>();
  private parser = new AssemblyAITurnParser();
  /**
   * True once the session is ENDING ON PURPOSE — set when a `closing`/
   * `closed` session event passes through emit() (user disconnect() emits
   * `closing`; a server Termination emits `closed` before the socket close).
   * A socket close without this flag is unexpected → fatal error.
   */
  private closing = false;

  constructor(private readonly options: AssemblyAIAdapterOptions = {}) {}

  private emit(e: TranscriptEvent): void {
    if (e.type === 'session' && (e.state === 'closing' || e.state === 'closed')) {
      this.closing = true;
    }
    for (const fn of this.handlers) fn(e);
  }

  onEvent(handler: (e: TranscriptEvent) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  async connect(config: VendorAdapterConfig): Promise<void> {
    if (this.ws) throw new Error('already connected');
    this.parser = new AssemblyAITurnParser();
    this.closing = false;
    this.emit({ type: 'session', state: 'connecting' });

    const token = await config.getToken();
    const params = new URLSearchParams({
      token,
      sample_rate: String(config.sampleRate),
      encoding: config.encoding,
    });
    if (!this.options.omitDiarizationParams) {
      params.set('speech_model', this.options.speechModel ?? SPEECH_MODEL);
      params.set('speaker_labels', 'true');
    }
    const ws = new WebSocket(`${WS_BASE}?${params.toString()}`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onmessage = (ev: MessageEvent) => {
      if (typeof ev.data !== 'string') return;
      let msg: AAIMessage;
      try {
        msg = JSON.parse(ev.data) as AAIMessage;
      } catch {
        return;
      }
      for (const e of this.parser.handleMessage(msg)) this.emit(e);
    };
    ws.onclose = (ev: Parameters<NonNullable<WebSocket['onclose']>>[0]) => {
      this.ws = null;
      // Unexpected close (auth failure / 1008 policy close / network drop)
      // while NOT intentionally disconnecting → fatal error, so the UI never
      // stays "recording" while frames silently drop.
      if (!this.closing && (ev.code !== 1000 || !ev.wasClean)) {
        this.emit({
          type: 'error',
          error: new Error(describeUnexpectedClose('assemblyai', ev)),
          fatal: true,
        });
      }
      this.emit({ type: 'session', state: 'closed' });
    };

    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error('assemblyai websocket failed to open'));
    });
    ws.onerror = () => {
      this.emit({
        type: 'error',
        error: new Error('assemblyai websocket error'),
        fatal: true,
      });
    };
  }

  sendAudio(frame: Int16Array): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    // Copy into a tight ArrayBuffer in case the view has an offset.
    const buf = frame.buffer.slice(
      frame.byteOffset,
      frame.byteOffset + frame.byteLength,
    ) as ArrayBuffer;
    this.ws.send(buf);
  }

  /** Sends the v3 Terminate message and awaits socket close. */
  async disconnect(): Promise<void> {
    const ws = this.ws;
    if (!ws) return;
    this.emit({ type: 'session', state: 'closing' }); // sets `closing` via emit()
    const closed = new Promise<void>((resolve) => {
      const prev = ws.onclose;
      ws.onclose = (ev: Parameters<NonNullable<WebSocket['onclose']>>[0]) => {
        if (typeof prev === 'function') prev.call(ws, ev);
        resolve();
      };
      // Fallback: if the server never closes, force-close after 3s.
      setTimeout(() => {
        if (ws.readyState !== WebSocket.CLOSED) ws.close();
        resolve();
      }, 3000);
    });
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'Terminate' }));
    }
    await closed;
    this.ws = null;
  }
}
