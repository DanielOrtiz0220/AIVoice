/**
 * ReplayAdapter — plays a recorded `TranscriptEvent` trace through the
 * standard `VendorAdapter` interface (the automated stand-in for live audio,
 * plan Task 18 / AIV-23 test harness).
 *
 * - `connect()` starts a timed replay honoring each entry's relative `atMs`
 *   offset, scaled by `speed` (2 = twice as fast). `instant: true` emits the
 *   whole trace synchronously inside connect() — no timers.
 * - The adapter emits its own `session` connecting/open envelope; `session`
 *   events INSIDE the trace are replayed verbatim like any other event
 *   (traces recorded via the ?dump=1 tee include them).
 * - `disconnect()` cancels pending timers and emits `session: closing` →
 *   `closed` (unless the trace itself already closed the session).
 * - `sendAudio()` is a no-op — there is no audio in a replay.
 *
 * The trace format is `RecordedTrace` (see fixtures/recordings/ and
 * scripts/record-events.md). `validateTrace` structurally checks a parsed
 * JSON trace against the TranscriptEvent schema; the fixture test uses it so
 * hand-authored traces cannot drift from the contract.
 */
import type {
  TranscriptEvent,
  TranscriptWord,
  VendorAdapter,
  VendorAdapterConfig,
} from './types';

/** One recorded event: `atMs` is the offset from replay start. */
export interface RecordedTraceEntry {
  atMs: number;
  event: TranscriptEvent;
}

export interface RecordedTrace {
  /** Trace schema marker. */
  schema: 'aivoice.trace';
  version: 1;
  /** Optional provenance (vendor, capture date, notes). */
  meta?: Record<string, unknown>;
  events: RecordedTraceEntry[];
}

export interface ReplayAdapterOptions {
  /** Playback speed multiplier (2 = twice as fast). Default 1. */
  speed?: number;
  /** Emit the entire trace synchronously inside connect(). Default false. */
  instant?: boolean;
  /** Injectable timer hooks (tests). Defaults to global setTimeout/clearTimeout. */
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
}

export class ReplayAdapter implements VendorAdapter {
  readonly vendorName = 'replay';
  private handlers = new Set<(e: TranscriptEvent) => void>();
  private timers: ReturnType<typeof setTimeout>[] = [];
  private connected = false;
  /** True once the TRACE emitted a session closed (disconnect won't re-close). */
  private traceClosed = false;
  private readonly speed: number;
  private readonly instant: boolean;
  private readonly setTimeoutFn: typeof setTimeout;
  private readonly clearTimeoutFn: typeof clearTimeout;

  constructor(
    private readonly trace: RecordedTrace,
    options: ReplayAdapterOptions = {},
  ) {
    this.speed = options.speed ?? 1;
    this.instant = options.instant ?? false;
    // Bind the global timers: calling window.setTimeout with `this` set to the
    // adapter instance throws "Illegal invocation" in real browsers.
    this.setTimeoutFn = options.setTimeoutFn ?? setTimeout.bind(globalThis);
    this.clearTimeoutFn = options.clearTimeoutFn ?? clearTimeout.bind(globalThis);
    if (!(this.speed > 0)) throw new Error(`invalid replay speed: ${this.speed}`);
  }

  onEvent(handler: (e: TranscriptEvent) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  private emit(e: TranscriptEvent): void {
    if (e.type === 'session' && e.state === 'closed') this.traceClosed = true;
    for (const fn of this.handlers) fn(e);
  }

  // config is part of the VendorAdapter contract but a replay needs no
  // token/audio parameters.
  async connect(_config?: VendorAdapterConfig): Promise<void> {
    if (this.connected) throw new Error('already connected');
    this.connected = true;
    this.traceClosed = false;
    this.emit({ type: 'session', state: 'connecting' });
    this.emit({ type: 'session', state: 'open', sessionId: 'replay' });

    // Defensive: replay in atMs order even if the file is out of order.
    const entries = [...this.trace.events].sort((a, b) => a.atMs - b.atMs);

    if (this.instant) {
      for (const entry of entries) this.emit(entry.event);
      return;
    }
    for (const entry of entries) {
      const timer = this.setTimeoutFn(() => this.emit(entry.event), entry.atMs / this.speed);
      this.timers.push(timer);
    }
  }

  async disconnect(): Promise<void> {
    if (!this.connected) return;
    for (const timer of this.timers) this.clearTimeoutFn(timer);
    this.timers = [];
    this.connected = false;
    if (!this.traceClosed) {
      this.emit({ type: 'session', state: 'closing' });
      this.emit({ type: 'session', state: 'closed' });
    }
  }

  /** No-op: a replay has no audio path. */
  sendAudio(_frame: Int16Array): void {}
}

// ---- Trace validation (structural TranscriptEvent schema check) -------------

const ATTRIBUTIONS = new Set(['PENDING', 'FINALIZED']);
const SESSION_STATES = new Set(['connecting', 'open', 'closing', 'closed']);

function isWord(w: unknown): w is TranscriptWord {
  if (typeof w !== 'object' || w === null) return false;
  const o = w as Record<string, unknown>;
  return (
    typeof o.text === 'string' &&
    (o.speakerId === null || typeof o.speakerId === 'string') &&
    typeof o.attribution === 'string' &&
    ATTRIBUTIONS.has(o.attribution) &&
    typeof o.startMs === 'number' &&
    typeof o.endMs === 'number' &&
    (o.confidence === undefined || typeof o.confidence === 'number') &&
    (o.language === undefined || typeof o.language === 'string') &&
    // PENDING words must not carry a committed speaker id; FINALIZED must.
    (o.attribution === 'PENDING' ? true : typeof o.speakerId === 'string')
  );
}

function eventErrors(e: unknown, path: string): string[] {
  if (typeof e !== 'object' || e === null) return [`${path}: not an object`];
  const o = e as Record<string, unknown>;
  switch (o.type) {
    case 'partial':
    case 'speaker-correction':
      if (typeof o.turnId !== 'string') return [`${path}: missing turnId`];
      if (!Array.isArray(o.words) || !o.words.every(isWord))
        return [`${path}: invalid words[]`];
      return [];
    case 'final':
    case 'text-correction':
      if (typeof o.turnId !== 'string') return [`${path}: missing turnId`];
      if (typeof o.text !== 'string') return [`${path}: missing text`];
      if (!Array.isArray(o.words) || !o.words.every(isWord))
        return [`${path}: invalid words[]`];
      return [];
    case 'speaker-merge':
      return typeof o.fromId === 'string' && typeof o.intoId === 'string'
        ? []
        : [`${path}: speaker-merge needs fromId/intoId`];
    case 'speaker-relabel':
      return typeof o.fromId === 'string' && typeof o.toId === 'string'
        ? []
        : [`${path}: speaker-relabel needs fromId/toId`];
    case 'session':
      return typeof o.state === 'string' && SESSION_STATES.has(o.state)
        ? []
        : [`${path}: invalid session state`];
    case 'error':
      // Recorded traces serialize errors as { message } — accept both shapes.
      return typeof o.fatal === 'boolean' ? [] : [`${path}: error missing fatal`];
    default:
      return [`${path}: unknown event type ${String(o.type)}`];
  }
}

/**
 * Structurally validate a parsed JSON trace against the TranscriptEvent
 * schema. Returns a list of problems ([] = valid).
 */
export function validateTrace(raw: unknown): string[] {
  if (typeof raw !== 'object' || raw === null) return ['trace: not an object'];
  const t = raw as Record<string, unknown>;
  const errors: string[] = [];
  if (t.schema !== 'aivoice.trace') errors.push('trace: schema must be "aivoice.trace"');
  if (t.version !== 1) errors.push('trace: version must be 1');
  if (!Array.isArray(t.events)) return [...errors, 'trace: events must be an array'];
  t.events.forEach((entry, i) => {
    if (typeof entry !== 'object' || entry === null) {
      errors.push(`events[${i}]: not an object`);
      return;
    }
    const rec = entry as Record<string, unknown>;
    if (typeof rec.atMs !== 'number' || rec.atMs < 0)
      errors.push(`events[${i}]: atMs must be a non-negative number`);
    errors.push(...eventErrors(rec.event, `events[${i}].event`));
  });
  return errors;
}

/** Parse + validate a trace; throws with all problems listed. */
export function parseTrace(raw: unknown): RecordedTrace {
  const errors = validateTrace(raw);
  if (errors.length > 0) {
    throw new Error(`invalid recorded trace:\n${errors.join('\n')}`);
  }
  return raw as RecordedTrace;
}
