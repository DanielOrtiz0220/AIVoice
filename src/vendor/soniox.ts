/**
 * Soniox real-time streaming adapter (stt-rt v5).
 *
 * !! UNVERIFIED LIVE !! — the bake-off skips Soniox (no API key was
 * provisioned; user decision on AIV-25). Message shapes below follow the
 * public docs (https://soniox.com/docs/api-reference/stt/websocket-api,
 * read 2026-07-15) and are exercised only by canned-fixture unit tests.
 * Field names (`tokens[].text/start_ms/end_ms/confidence/is_final/speaker`,
 * `finished`, `error_code`/`error_message`) have NOT been confirmed against
 * a live account — re-verify with scripts/bakeoff.ts once a key exists.
 *
 * Wire protocol (per docs):
 *   - connect to wss://stt-rt.soniox.com/transcribe-websocket
 *   - first message = JSON config incl. api_key (Soniox supports temporary
 *     API keys minted server-side; the adapter takes whatever
 *     config.getToken() returns and sends it as api_key)
 *   - then raw binary audio frames
 *   - responses: { tokens: [...], final_audio_proc_ms, total_audio_proc_ms }
 *     where non-final tokens (is_final:false) are provisional and re-sent
 *     until finalized; a token stream is flat (no turn ids).
 *   - graceful end: send an EMPTY frame; server replies { finished: true }
 *     and closes.
 */
import {
  describeUnexpectedClose,
  type TranscriptEvent,
  type TranscriptWord,
  type VendorAdapter,
  type VendorAdapterConfig,
} from './types';

// ---- Wire constants -----------------------------------------------------------

export const SONIOX_WS_URL = 'wss://stt-rt.soniox.com/transcribe-websocket';
export const SONIOX_MODEL = 'stt-rt-v5';

// ---- Message shapes (docs-derived; unverified live) -----------------------------

export interface SonioxToken {
  text: string;
  start_ms?: number;
  end_ms?: number;
  confidence?: number;
  is_final: boolean;
  /** Speaker label, e.g. "1", "2" — only when enable_speaker_diarization. */
  speaker?: string;
  language?: string;
}

export interface SonioxResponse {
  tokens: SonioxToken[];
  final_audio_proc_ms?: number;
  total_audio_proc_ms?: number;
  finished?: boolean;
  error_code?: number;
  error_type?: string;
  error_message?: string;
}

// ---- Pure parser: token stream → TranscriptEvents --------------------------------

/**
 * Soniox emits a flat token stream: each response carries zero or more newly
 * FINALIZED tokens (is_final:true, never re-sent) followed by the current
 * provisional tail (is_final:false, re-sent/replaced on every response).
 *
 * Mapping to the shared turn-oriented union:
 *   - Final tokens are accumulated into the current segment. A segment closes
 *     (→ `final` event) when a finalized token ends with terminal punctuation
 *     or when the speaker label changes; `finished` flushes the remainder.
 *   - The provisional tail is emitted as a `partial` for the current segment
 *     on every response (replace-per-turnId semantics).
 *
 * Tokens are SUBWORDS: a token starting with a space begins a new word;
 * otherwise it continues the previous one. Words are stitched accordingly.
 */
export class SonioxParser {
  private segment = 0;
  /** finalized words of the still-open segment */
  private open: TranscriptWord[] = [];
  private sawFirstResponse = false;

  handleMessage(msg: SonioxResponse): TranscriptEvent[] {
    const events: TranscriptEvent[] = [];

    if (msg.error_code !== undefined || msg.error_message !== undefined) {
      return [
        {
          type: 'error',
          error: new Error(
            `soniox ${msg.error_code ?? ''} ${msg.error_type ?? ''}: ${msg.error_message ?? ''}`.trim(),
          ),
          fatal: true, // per docs: server closes the connection after an error
        },
      ];
    }

    if (!this.sawFirstResponse) {
      this.sawFirstResponse = true;
      events.push({ type: 'session', state: 'open' });
    }

    const finals = msg.tokens.filter((t) => t.is_final);
    const provisional = msg.tokens.filter((t) => !t.is_final);

    // Stitch newly-final subword tokens into the open segment.
    for (const t of finals) {
      appendToken(this.open, t, 'FINALIZED');
      const last = this.open[this.open.length - 1];
      const speakerChanged =
        this.open.length >= 2 &&
        this.open[this.open.length - 2].speakerId !== last.speakerId &&
        last.speakerId !== null &&
        this.open[this.open.length - 2].speakerId !== null;
      if (speakerChanged) {
        // Close the segment BEFORE the word that switched speaker.
        const carried = this.open.pop()!;
        events.push(this.closeSegment());
        this.open.push(carried);
      } else if (isSegmentEnd(last.text)) {
        events.push(this.closeSegment());
      }
    }

    // Provisional tail → partial for the current segment.
    if (provisional.length > 0) {
      const words: TranscriptWord[] = [];
      for (const t of provisional) appendToken(words, t, 'PENDING');
      events.push({ type: 'partial', turnId: `seg_${this.segment}`, words });
    }

    if (msg.finished) {
      if (this.open.length > 0) events.push(this.closeSegment());
      events.push({ type: 'session', state: 'closed' });
    }

    return events;
  }

  private closeSegment(): TranscriptEvent {
    const words = this.open;
    this.open = [];
    const turnId = `seg_${this.segment}`;
    this.segment += 1;
    return {
      type: 'final',
      turnId,
      words,
      text: words.map((w) => w.text).join(' '),
    };
  }
}

/** True when a finalized word plausibly ends a segment (sentence end). */
function isSegmentEnd(text: string): boolean {
  return /[.!?]$/.test(text);
}

/**
 * Appends a (possibly subword) token to a word list: a leading space (or an
 * empty list) starts a new word; otherwise the token extends the last word.
 */
function appendToken(
  words: TranscriptWord[],
  t: SonioxToken,
  attribution: 'PENDING' | 'FINALIZED',
): void {
  const startsWord = t.text.startsWith(' ') || words.length === 0;
  const clean = t.text.trim();
  if (clean.length === 0) return;
  const speakerId = t.speaker ?? null;
  if (startsWord) {
    words.push({
      text: clean,
      speakerId,
      // A token without a speaker label stays PENDING even if is_final.
      attribution: speakerId === null ? 'PENDING' : attribution,
      startMs: t.start_ms ?? 0,
      endMs: t.end_ms ?? t.start_ms ?? 0,
      ...(t.confidence !== undefined ? { confidence: t.confidence } : {}),
      ...(t.language !== undefined ? { language: t.language } : {}),
    });
  } else {
    const prev = words[words.length - 1];
    prev.text += clean;
    if (t.end_ms !== undefined) prev.endMs = t.end_ms;
  }
}

// ---- Adapter ---------------------------------------------------------------------

export class SonioxAdapter implements VendorAdapter {
  readonly vendorName = 'soniox';
  private ws: WebSocket | null = null;
  private handlers = new Set<(e: TranscriptEvent) => void>();
  private parser = new SonioxParser();

  /**
   * True once the session is ENDING ON PURPOSE — set when a `closing`/
   * `closed` session event passes through emit() (user disconnect() emits
   * `closing`; the server's { finished } response emits `closed` before the
   * socket close). A socket close without this flag is unexpected → fatal
   * error.
   */
  private closing = false;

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
    this.parser = new SonioxParser();
    this.closing = false;
    this.emit({ type: 'session', state: 'connecting' });

    const apiKey = await config.getToken(); // long-lived or temporary key
    const ws = new WebSocket(SONIOX_WS_URL);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onmessage = (ev: MessageEvent) => {
      if (typeof ev.data !== 'string') return;
      let msg: SonioxResponse;
      try {
        msg = JSON.parse(ev.data) as SonioxResponse;
      } catch {
        return;
      }
      for (const e of this.parser.handleMessage(msg)) this.emit(e);
    };
    ws.onclose = (ev: Parameters<NonNullable<WebSocket['onclose']>>[0]) => {
      this.ws = null;
      // Unexpected close (auth failure / policy close / network drop) while
      // NOT intentionally disconnecting → fatal error, so the UI never stays
      // "recording" while frames silently drop.
      if (!this.closing && (ev.code !== 1000 || !ev.wasClean)) {
        this.emit({
          type: 'error',
          error: new Error(describeUnexpectedClose('soniox', ev)),
          fatal: true,
        });
      }
      this.emit({ type: 'session', state: 'closed' });
    };

    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => {
        // First message = session config (docs: api_key, model, audio_format).
        ws.send(
          JSON.stringify({
            api_key: apiKey,
            model: SONIOX_MODEL,
            audio_format: config.encoding, // 'pcm_s16le'
            sample_rate: config.sampleRate,
            num_channels: 1,
            enable_speaker_diarization: true,
          }),
        );
        resolve();
      };
      ws.onerror = () => reject(new Error('soniox websocket failed to open'));
    });
    ws.onerror = () => {
      this.emit({
        type: 'error',
        error: new Error('soniox websocket error'),
        fatal: true,
      });
    };
  }

  sendAudio(frame: Int16Array): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const buf = frame.buffer.slice(
      frame.byteOffset,
      frame.byteOffset + frame.byteLength,
    ) as ArrayBuffer;
    this.ws.send(buf);
  }

  /** Sends the empty end-of-audio frame and awaits { finished } / close. */
  async disconnect(): Promise<void> {
    const ws = this.ws;
    if (!ws) return;
    this.emit({ type: 'session', state: 'closing' });
    const closed = new Promise<void>((resolve) => {
      const prev = ws.onclose;
      ws.onclose = (ev: Parameters<NonNullable<WebSocket['onclose']>>[0]) => {
        if (typeof prev === 'function') prev.call(ws, ev);
        resolve();
      };
      setTimeout(() => {
        if (ws.readyState !== WebSocket.CLOSED) ws.close();
        resolve();
      }, 10_000);
    });
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(''); // empty frame = graceful end-of-stream (per docs)
    }
    await closed;
    this.ws = null;
  }
}
