import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createTranscriptStore } from '../transcript/store';
import { createSpeakerLabelMap } from '../transcript/speakers';
import { createFixturePlayer } from './replay';
import { demoConversation, DEMO_SPEAKERS } from './demo-conversation';
import type { TranscriptEvent } from '../vendor/types';

const { A, B, B2, C, E, GHOST } = DEMO_SPEAKERS;

function harness(entries = demoConversation, speed?: number) {
  const store = createTranscriptStore();
  const labels = createSpeakerLabelMap();
  const events: TranscriptEvent[] = [];
  const player = createFixturePlayer({
    store,
    labels,
    entries,
    speed,
    onEvent: (e) => events.push(e),
  });
  return { store, labels, player, events };
}

describe('demo-conversation fixture', () => {
  it('is ordered by non-decreasing atMs', () => {
    for (let i = 1; i < demoConversation.length; i++) {
      expect(demoConversation[i].atMs).toBeGreaterThanOrEqual(demoConversation[i - 1].atMs);
    }
  });

  it('covers ≥3 speakers, code-switching, a merge and a relabel', () => {
    const types = demoConversation.map((e) => e.event.type);
    expect(types).toContain('speaker-merge');
    expect(types).toContain('speaker-relabel');
    const finalSpeakers = new Set(
      demoConversation.flatMap((e) =>
        e.event.type === 'final'
          ? e.event.words.map((w) => w.speakerId).filter((s): s is string => s !== null)
          : [],
      ),
    );
    expect(finalSpeakers.size).toBeGreaterThanOrEqual(3);
    const languages = new Set(
      demoConversation.flatMap((e) =>
        'words' in e.event ? e.event.words.map((w) => w.language).filter(Boolean) : [],
      ),
    );
    expect(languages).toContain('de');
    expect(languages).toContain('es');
    expect(languages).toContain('fr');
  });
});

describe('FixturePlayer.instant()', () => {
  it('applies the full script synchronously and reaches the correct end-state', () => {
    const { store, player } = harness();
    player.instant();
    expect(player.isDone()).toBe(true);
    expect(player.isPlaying()).toBe(false);
    expect(player.position()).toBe(demoConversation.length);

    const deltas = store.getDeltas();
    // 8 finals (t1..t8) + 1 speaker-correction (t4). Partials never append.
    expect(deltas.filter((d) => d.kind === 'turn-final')).toHaveLength(8);
    expect(deltas.filter((d) => d.kind === 'speaker-correction')).toHaveLength(1);

    // t4 arrived PENDING with no speaker, then resolved to C.
    const t4 = deltas.find((d) => d.kind === 'turn-final' && d.turnId === 't4');
    expect(t4).toMatchObject({ attribution: 'PENDING', speakerId: null });
    const corr = deltas.find((d) => d.kind === 'speaker-correction');
    expect(corr).toMatchObject({ turnId: 't4', speakerId: C });

    // Words survive intact (incl. language tags).
    const t3 = deltas.find((d) => d.kind === 'turn-final' && d.turnId === 't3');
    expect(t3?.kind === 'turn-final' && t3.words.some((w) => w.language === 'de')).toBe(true);
  });

  it('labels: first-appearance numbering, merge collapses E into A, relabel keeps B alive as B2', () => {
    const { labels, player } = harness();
    player.instant();

    expect(labels.labelFor(A)).toBe('Speaker 1');
    expect(labels.labelFor(B2)).toBe('Speaker 2'); // relabel carried B's identity
    expect(labels.labelFor(B)).toBe('Speaker 2'); // retired id resolves to the same pane
    expect(labels.labelFor(C)).toBe('Speaker 3');
    expect(labels.labelFor(E)).toBe('Speaker 1'); // merged into A

    // Open speakers: A, B2(-as-Speaker-2), C — E and B resolve elsewhere.
    const open = labels.speakers();
    expect(open.map((s) => s.label).sort()).toEqual(['Speaker 1', 'Speaker 2', 'Speaker 3']);
    expect(open.map((s) => s.speakerId)).not.toContain(E);
  });

  it('never registers the PENDING-only ghost speaker (no pane on PENDING alone)', () => {
    const { store, labels, player } = harness();
    player.instant();

    // No store delta mentions the ghost …
    const deltas = store.getDeltas();
    expect(
      deltas.some(
        (d) =>
          (d.kind === 'turn-final' &&
            (d.speakerId === GHOST || d.words.some((w) => w.speakerId === GHOST))) ||
          (d.kind === 'speaker-correction' && d.speakerId === GHOST),
      ),
    ).toBe(false);
    // … and the label map never saw it.
    expect(labels.speakers().map((s) => s.speakerId)).not.toContain(GHOST);
    // The ghost's words live only in the in-flight partials (tail strip).
    expect(player.partials().get('t9')?.every((w) => w.attribution === 'PENDING')).toBe(true);
  });

  it('keeps trailing interim partials in-flight, out of the store', () => {
    const { store, player } = harness();
    player.instant();
    expect(player.partials().has('t10')).toBe(true);
    expect(store.getDeltas().some((d) => 'turnId' in d && d.turnId === 't10')).toBe(false);
  });
});

describe('FixturePlayer timed dispatch', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('dispatches events in script order at atMs offsets (scaled by speed)', () => {
    const { player, events } = harness(demoConversation, 2); // 2x speed
    player.play();
    expect(player.isPlaying()).toBe(true);

    // First entry is at atMs 0 → fires on the first tick.
    vi.advanceTimersByTime(0);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'session', state: 'connecting' });

    // atMs 200 at 2x → +100ms.
    vi.advanceTimersByTime(99);
    expect(events).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ type: 'session', state: 'open' });

    // Drain the rest; order must equal the script order.
    vi.advanceTimersByTime(demoConversation[demoConversation.length - 1].atMs / 2);
    expect(player.isDone()).toBe(true);
    expect(player.isPlaying()).toBe(false);
    expect(events.map((e) => e.type)).toEqual(demoConversation.map((e) => e.event.type));
  });

  it('pause() stops the clock; play() resumes; step() advances one event while paused', () => {
    const { player, events } = harness();
    player.play();
    vi.advanceTimersByTime(200); // entries at 0 and 200
    expect(events).toHaveLength(2);

    player.pause();
    vi.advanceTimersByTime(60_000);
    expect(events).toHaveLength(2); // nothing while paused

    expect(player.step()).toBe(true); // manual single-step
    expect(events).toHaveLength(3);
    expect(player.isPlaying()).toBe(false);

    player.play(); // resume the clock
    vi.advanceTimersByTime(60_000);
    expect(player.isDone()).toBe(true);
    expect(events).toHaveLength(demoConversation.length);
  });

  it('step() returns false once the script is exhausted', () => {
    const { player } = harness();
    player.instant();
    expect(player.step()).toBe(false);
  });
});
