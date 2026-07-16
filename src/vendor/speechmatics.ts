/**
 * Speechmatics real-time streaming adapter (RT WebSocket API v2).
 *
 * EVERYTHING vendor-specific lives in this file: the endpoint, the
 * StartRecognition handshake, the AddTranscript/AddPartialTranscript result
 * shapes, and the 'UU' (unidentified) speaker sentinel.
 *
 * Wire details verified against https://docs.speechmatics.com/api-ref/realtime-transcription-websocket
 * and a live run (see README "Live wire findings — Speechmatics", 2026-07-15):
 *   - endpoint: wss://eu2.rt.speechmatics.com/v2, auth via short-lived JWT in
 *     the `jwt` query param. The JWT is minted server-side with
 *     POST https://mp.speechmatics.com/v1/api_keys?type=rt (Authorization:
 *     Bearer <long-lived key>, body {"ttl": 60}) → { key_value } (confirmed
 *     live: 201 with { apikey_id, key_value }).
 *   - client → StartRecognition; server acks with RecognitionStarted before
 *     audio is accepted; audio = raw binary frames (AddAudio); shutdown =
 *     EndOfStream { last_seq_no } → EndOfTranscript.
 *   - per-word speaker: results[].alternatives[0].speaker, labels 'S1','S2',…
 *     ('UU' = unidentified → PENDING here).
 *   - max_delay MUST be ~1s for the bake-off latency comparison (default 4s).
 */
import {
  describeUnexpectedClose,
  type TranscriptEvent,
  type TranscriptWord,
  type VendorAdapter,
  type VendorAdapterConfig,
} from './types';

// ---- Wire constants ---------------------------------------------------------

export const SPEECHMATICS_WS_URL = 'wss://eu2.rt.speechmatics.com/v2';

/** Speechmatics sentinel for "speaker not identified (yet)". */
const UNIDENTIFIED_SPEAKER = 'UU';

/**
 * transcription_config pinned by the bake-off task: max_delay ~1s is REQUIRED
 * (the 4s default is far too slow for a latency comparison).
 */
export const SPEECHMATICS_TRANSCRIPTION_CONFIG = {
  language: 'en',
  enable_partials: true,
  max_delay: 1,
  max_delay_mode: 'flexible',
  diarization: 'speaker',
} as const;

// ---- RT v2 message shapes ----------------------------------------------------

export interface SMAlternative {
  content: string;
  confidence?: number;
  language?: string;
  /** 'S1', 'S2', … or 'UU' when unidentified. Only set with diarization:speaker. */
  speaker?: string;
}

export interface SMResult {
  type: 'word' | 'punctuation' | 'entity';
  start_time: number; // seconds from stream start
  end_time: number;
  attaches_to?: 'next' | 'previous' | 'none' | 'both';
  is_eos?: boolean;
  alternatives?: SMAlternative[];
}

export interface SMTranscriptMessage {
  message: 'AddTranscript' | 'AddPartialTranscript';
  format?: string;
  metadata: { start_time: number; end_time: number; transcript: string };
  results: SMResult[];
}

export interface SMRecognitionStarted {
  message: 'RecognitionStarted';
  id?: string;
  orchestrator_version?: string;
}

export interface SMErrorMessage {
  message: 'Error';
  type: string;
  reason?: string;
}

export interface SMOtherMessage {
  message: 'AudioAdded' | 'EndOfTranscript' | 'Info' | 'Warning';
  [key: string]: unknown;
}

export type SMMessage =
  | SMTranscriptMessage
  | SMRecognitionStarted
  | SMErrorMessage
  | SMOtherMessage;

// ---- Pure parser: RT v2 messages → TranscriptEvents --------------------------

/**
 * Maps a results[] array to TranscriptWords.
 * - `word` results become words; `punctuation` with attaches_to:'previous'
 *   is appended to the preceding word's text (matching how AssemblyAI words
 *   already carry trailing punctuation).
 * - Speechmatics timestamps are SECONDS; the shared contract wants ms.
 * - Partials carry attribution PENDING (speaker may still change until the
 *   Final); the current speaker estimate is preserved in speakerId.
 */
export function mapResults(results: SMResult[], pending: boolean): TranscriptWord[] {
  const words: TranscriptWord[] = [];
  for (const r of results) {
    const alt = r.alternatives?.[0];
    if (!alt) continue;
    if (r.type === 'punctuation') {
      const prev = words[words.length - 1];
      if (prev) prev.text += alt.content;
      continue;
    }
    const rawSpeaker = alt.speaker;
    const unidentified = rawSpeaker == null || rawSpeaker === UNIDENTIFIED_SPEAKER;
    words.push({
      text: alt.content,
      speakerId: unidentified ? null : rawSpeaker,
      attribution: pending || unidentified ? 'PENDING' : 'FINALIZED',
      startMs: Math.round(r.start_time * 1000),
      endMs: Math.round(r.end_time * 1000),
      ...(alt.confidence !== undefined ? { confidence: alt.confidence } : {}),
      ...(alt.language !== undefined ? { language: alt.language } : {}),
    });
  }
  return words;
}

/**
 * Stateful translator from RT v2 messages to the shared TranscriptEvent union.
 * Pure with respect to I/O (no sockets) so it is unit-testable with canned
 * vendor JSON.
 *
 * Turn semantics: Speechmatics has no turn ids. Each AddTranscript closes one
 * segment; the in-flight AddPartialTranscript stream describes the NEXT
 * (still-open) segment. Both share `seg_${n}` so consumers get
 * replace-per-turnId partials that converge into the final.
 */
export class SpeechmaticsParser {
  private segment = 0;

  handleMessage(msg: SMMessage): TranscriptEvent[] {
    switch (msg.message) {
      case 'RecognitionStarted':
        return [
          {
            type: 'session',
            state: 'open',
            ...((msg as SMRecognitionStarted).id
              ? { sessionId: (msg as SMRecognitionStarted).id }
              : {}),
          },
        ];
      case 'EndOfTranscript':
        return [{ type: 'session', state: 'closed' }];
      case 'Error': {
        const err = msg as SMErrorMessage;
        return [
          {
            type: 'error',
            error: new Error(`speechmatics ${err.type}: ${err.reason ?? ''}`),
            fatal: true, // per docs: after any Error the session is terminated
          },
        ];
      }
      case 'AddPartialTranscript': {
        const m = msg as SMTranscriptMessage;
        return [
          {
            type: 'partial',
            turnId: `seg_${this.segment}`,
            words: mapResults(m.results, true),
          },
        ];
      }
      case 'AddTranscript': {
        const m = msg as SMTranscriptMessage;
        const words = mapResults(m.results, false);
        if (words.length === 0) return []; // silence-only segment
        const turnId = `seg_${this.segment}`;
        this.segment += 1;
        return [{ type: 'final', turnId, words, text: m.metadata.transcript.trim() }];
      }
      default:
        return []; // AudioAdded / Info / Warning
    }
  }
}

// ---- Adapter ------------------------------------------------------------------

export class SpeechmaticsAdapter implements VendorAdapter {
  readonly vendorName = 'speechmatics';
  private ws: WebSocket | null = null;
  private handlers = new Set<(e: TranscriptEvent) => void>();
  private parser = new SpeechmaticsParser();
  private seqNo = 0; // AddAudio (binary) frames sent — needed for EndOfStream

  /**
   * True once the session is ENDING ON PURPOSE — set when a `closing`/
   * `closed` session event passes through emit() (user disconnect() emits
   * `closing`; a server EndOfTranscript emits `closed` before the socket
   * close). A socket close without this flag is unexpected → fatal error.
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

  /**
   * Opens the socket, sends StartRecognition, and resolves once the server
   * acks with RecognitionStarted (audio sent earlier is not accepted).
   */
  async connect(config: VendorAdapterConfig): Promise<void> {
    if (this.ws) throw new Error('already connected');
    this.parser = new SpeechmaticsParser();
    this.seqNo = 0;
    this.closing = false;
    this.emit({ type: 'session', state: 'connecting' });

    const jwt = await config.getToken();
    const ws = new WebSocket(`${SPEECHMATICS_WS_URL}?jwt=${encodeURIComponent(jwt)}`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    const started = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('speechmatics: no RecognitionStarted within 10s')),
        10_000,
      );
      ws.onmessage = (ev: MessageEvent) => {
        if (typeof ev.data !== 'string') return;
        let msg: SMMessage;
        try {
          msg = JSON.parse(ev.data) as SMMessage;
        } catch {
          return;
        }
        for (const e of this.parser.handleMessage(msg)) {
          this.emit(e);
          if (e.type === 'session' && e.state === 'open') {
            clearTimeout(timer);
            resolve();
          }
          if (e.type === 'error' && e.fatal) {
            clearTimeout(timer);
            reject(e.error);
          }
        }
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error('speechmatics websocket failed to open'));
      };
      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            message: 'StartRecognition',
            audio_format: {
              type: 'raw',
              encoding: config.encoding, // pcm_s16le
              sample_rate: config.sampleRate,
            },
            transcription_config: SPEECHMATICS_TRANSCRIPTION_CONFIG,
          }),
        );
      };
    });

    ws.onclose = (ev: Parameters<NonNullable<WebSocket['onclose']>>[0]) => {
      this.ws = null;
      // Unexpected close (auth failure / policy close / network drop) while
      // NOT intentionally disconnecting → fatal error, so the UI never stays
      // "recording" while frames silently drop.
      if (!this.closing && (ev.code !== 1000 || !ev.wasClean)) {
        this.emit({
          type: 'error',
          error: new Error(describeUnexpectedClose('speechmatics', ev)),
          fatal: true,
        });
      }
      this.emit({ type: 'session', state: 'closed' });
    };

    await started;

    // Post-handshake handlers (the handshake handler above resolved already;
    // keep parsing all subsequent messages).
    ws.onerror = () => {
      this.emit({
        type: 'error',
        error: new Error('speechmatics websocket error'),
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
    this.seqNo += 1;
    this.ws.send(buf);
  }

  /** Sends EndOfStream and awaits EndOfTranscript / socket close. */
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
      // Fallback: if the server never closes, force-close after 10s (the
      // server may still be draining finals for the tail audio).
      setTimeout(() => {
        if (ws.readyState !== WebSocket.CLOSED) ws.close();
        resolve();
      }, 10_000);
    });
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ message: 'EndOfStream', last_seq_no: this.seqNo }));
    }
    await closed;
    this.ws = null;
  }
}
