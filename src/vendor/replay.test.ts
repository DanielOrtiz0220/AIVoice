// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ReplayAdapter, parseTrace, validateTrace, type RecordedTrace } from './replay';
import type { TranscriptEvent } from './types';

const FIXTURE_PATH = fileURLToPath(
  new URL('../../fixtures/recordings/two-speaker-proposal.json', import.meta.url),
);

function loadFixture(): RecordedTrace {
  return parseTrace(JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')));
}

function collect(adapter: ReplayAdapter): TranscriptEvent[] {
  const events: TranscriptEvent[] = [];
  adapter.onEvent((e) => events.push(e));
  return events;
}

const CONFIG = {
  sampleRate: 16000 as const,
  encoding: 'pcm_s16le' as const,
  getToken: async () => 'unused',
};

describe('two-speaker-proposal trace fixture', () => {
  it('validates against the TranscriptEvent schema', () => {
    const raw = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));
    expect(validateTrace(raw)).toEqual([]);
  });

  it('has 2+ speakers, a proposal, PENDING→FINALIZED, and a speaker-correction', () => {
    const trace = loadFixture();
    const events = trace.events.map((e) => e.event);

    const finals = events.filter((e) => e.type === 'final');
    const speakers = new Set(
      finals.flatMap((f) => f.words.map((w) => w.speakerId)).filter((s) => s !== null),
    );
    expect(speakers.size).toBeGreaterThanOrEqual(2);

    // A clear proposal exists.
    expect(finals.some((f) => /propose/i.test(f.text))).toBe(true);

    // Wire behavior: speaker ABSENT while pending, PRESENT on finals.
    const partials = events.filter((e) => e.type === 'partial');
    expect(partials.length).toBeGreaterThan(0);
    for (const p of partials) {
      expect(p.words.every((w) => w.speakerId === null && w.attribution === 'PENDING')).toBe(
        true,
      );
    }
    for (const f of finals) {
      expect(f.words.every((w) => w.speakerId !== null && w.attribution === 'FINALIZED')).toBe(
        true,
      );
    }

    // PENDING→FINALIZED: some turn appears first as partial then as final.
    const partialTurnIds = new Set(partials.map((p) => p.turnId));
    expect(finals.some((f) => partialTurnIds.has(f.turnId))).toBe(true);

    // Exactly the one hand-authored speaker-correction.
    expect(events.filter((e) => e.type === 'speaker-correction').length).toBeGreaterThanOrEqual(
      1,
    );

    // atMs offsets ascend.
    const offsets = trace.events.map((e) => e.atMs);
    expect([...offsets].sort((a, b) => a - b)).toEqual(offsets);
  });
});

describe('validateTrace', () => {
  it('rejects wrong schema/version and malformed events with named problems', () => {
    expect(validateTrace({ schema: 'nope', version: 2, events: 'x' })).toEqual([
      'trace: schema must be "aivoice.trace"',
      'trace: version must be 1',
      'trace: events must be an array',
    ]);
    const errors = validateTrace({
      schema: 'aivoice.trace',
      version: 1,
      events: [
        { atMs: -5, event: { type: 'final', turnId: 't0' } }, // missing text/words
        { atMs: 0, event: { type: 'wat' } },
        {
          atMs: 1,
          event: {
            type: 'final',
            turnId: 't1',
            text: 'hi',
            // FINALIZED word without a speakerId → invalid per wire behavior
            words: [
              { text: 'hi', speakerId: null, attribution: 'FINALIZED', startMs: 0, endMs: 1 },
            ],
          },
        },
      ],
    });
    expect(errors).toContain('events[0]: atMs must be a non-negative number');
    expect(errors).toContain('events[0].event: final missing text');
    expect(errors).toContain('events[1].event: unknown event type wat');
    expect(errors).toContain('events[2].event: invalid words[]');
  });

  it('parseTrace throws on invalid input and returns the trace when valid', () => {
    expect(() => parseTrace({})).toThrow(/invalid recorded trace/);
    const trace = loadFixture();
    expect(trace.events.length).toBeGreaterThan(0);
  });
});

describe('ReplayAdapter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('instant mode emits the full trace synchronously inside connect()', async () => {
    const adapter = new ReplayAdapter(loadFixture(), { instant: true });
    const events = collect(adapter);
    await adapter.connect(CONFIG);

    // connecting + open envelope, then every trace event in order.
    expect(events[0]).toEqual({ type: 'session', state: 'connecting' });
    expect(events[1]).toEqual({ type: 'session', state: 'open', sessionId: 'replay' });
    const traceEvents = loadFixture().events.map((e) => e.event);
    expect(events.slice(2)).toEqual(traceEvents);
  });

  it('timed mode honors relative atMs offsets in order', async () => {
    const trace: RecordedTrace = {
      schema: 'aivoice.trace',
      version: 1,
      events: [
        { atMs: 100, event: { type: 'session', state: 'open' } },
        { atMs: 300, event: { type: 'speaker-merge', fromId: 'B', intoId: 'A' } },
        { atMs: 600, event: { type: 'session', state: 'closed' } },
      ],
    };
    const adapter = new ReplayAdapter(trace);
    const events = collect(adapter);
    await adapter.connect(CONFIG);
    expect(events).toHaveLength(2); // only the connect envelope so far

    await vi.advanceTimersByTimeAsync(99);
    expect(events).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1); // t=100
    expect(events).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(200); // t=300
    expect(events).toHaveLength(4);
    expect(events[3]).toEqual({ type: 'speaker-merge', fromId: 'B', intoId: 'A' });
    await vi.advanceTimersByTimeAsync(300); // t=600
    expect(events).toHaveLength(5);
    expect(events[4]).toEqual({ type: 'session', state: 'closed' });
  });

  it('speed multiplier scales the pacing (speed 2 = half the wait)', async () => {
    const trace: RecordedTrace = {
      schema: 'aivoice.trace',
      version: 1,
      events: [{ atMs: 1000, event: { type: 'session', state: 'closed' } }],
    };
    const adapter = new ReplayAdapter(trace, { speed: 2 });
    const events = collect(adapter);
    await adapter.connect(CONFIG);
    await vi.advanceTimersByTimeAsync(499);
    expect(events).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1); // t=500 = 1000/2
    expect(events).toHaveLength(3);
  });

  it('full fixture replays in trace order when timers run out', async () => {
    const fixture = loadFixture();
    const adapter = new ReplayAdapter(fixture, { speed: 10 });
    const events = collect(adapter);
    await adapter.connect(CONFIG);
    await vi.runAllTimersAsync();
    expect(events.slice(2)).toEqual(fixture.events.map((e) => e.event));
  });

  it('disconnect() cancels pending timers and emits closing→closed', async () => {
    const trace: RecordedTrace = {
      schema: 'aivoice.trace',
      version: 1,
      events: [
        { atMs: 100, event: { type: 'speaker-relabel', fromId: 'X', toId: 'Y' } },
        { atMs: 5000, event: { type: 'final', turnId: 't', text: 'late', words: [] } },
      ],
    };
    const adapter = new ReplayAdapter(trace);
    const events = collect(adapter);
    await adapter.connect(CONFIG);
    await vi.advanceTimersByTimeAsync(100);
    await adapter.disconnect();

    expect(events.map((e) => e.type)).toEqual([
      'session',
      'session',
      'speaker-relabel',
      'session',
      'session',
    ]);
    expect(events.at(-2)).toEqual({ type: 'session', state: 'closing' });
    expect(events.at(-1)).toEqual({ type: 'session', state: 'closed' });

    // The 5000 ms event never fires.
    await vi.runAllTimersAsync();
    expect(events).toHaveLength(5);
  });

  it('disconnect() after the trace already closed the session does not re-close', async () => {
    const adapter = new ReplayAdapter(loadFixture(), { instant: true });
    const events = collect(adapter);
    await adapter.connect(CONFIG);
    const before = events.length;
    await adapter.disconnect();
    expect(events).toHaveLength(before); // no extra closing/closed
  });

  it('sendAudio is a no-op and connect() rejects double-connect', async () => {
    const adapter = new ReplayAdapter(loadFixture(), { instant: true });
    await adapter.connect(CONFIG);
    expect(() => adapter.sendAudio(new Int16Array(800))).not.toThrow();
    await expect(adapter.connect(CONFIG)).rejects.toThrow(/already connected/);
  });

  it('rejects a non-positive speed', () => {
    expect(() => new ReplayAdapter(loadFixture(), { speed: 0 })).toThrow(/invalid replay speed/);
  });

  it('unsubscribing a handler stops delivery', async () => {
    const adapter = new ReplayAdapter(loadFixture(), { instant: true });
    const events: TranscriptEvent[] = [];
    const unsubscribe = adapter.onEvent((e) => events.push(e));
    unsubscribe();
    await adapter.connect(CONFIG);
    expect(events).toHaveLength(0);
  });
});
