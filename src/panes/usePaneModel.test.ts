/**
 * Pane-model selector tests (AIV-19 Task 10) — fixture-replay checkpoints
 * over the pure `buildPaneModel` selectors:
 *   - pane count/order at key timestamps (first-FINALIZED order, newest last)
 *   - no pane on PENDING alone (ghost speaker stays in the tail strip)
 *   - tail-strip contents in arrival order
 *   - PENDING→FINALIZED resolution moves words strip→pane, creating the
 *     pane at that moment
 *   - merged speaker's lines land at the merge target's tail (append-only)
 *   - text-correction (batch repair) folds in place
 *   - timestamps, code-switch segments, language meta
 */
import { describe, it, expect } from 'vitest';
import { createTranscriptStore } from '../transcript/store';
import { createSpeakerLabelMap } from '../transcript/speakers';
import { createFixturePlayer } from '../fixtures/replay';
import { demoConversation, DEMO_SPEAKERS } from '../fixtures/demo-conversation';
import {
  buildPaneModel,
  createMergeSeqTracker,
  formatTimestamp,
  wordsToSegments,
} from './usePaneModel';
import type { TranscriptWord } from '../vendor/types';

const { A, B2, C, E } = DEMO_SPEAKERS;

/** Fixture harness: play the demo script up to (and incl.) entry `upTo`. */
function playFixture(upTo?: number) {
  const store = createTranscriptStore();
  const labels = createSpeakerLabelMap();
  const tracker = createMergeSeqTracker(store, labels);
  const player = createFixturePlayer({ store, labels });
  const limit = upTo ?? demoConversation.length - 1;
  for (let i = 0; i <= limit; i++) player.step();
  const model = () =>
    buildPaneModel({
      deltas: store.getDeltas(),
      labels,
      partials: player.partials(),
      mergeSeqs: tracker.mergeSeqs,
    });
  return { store, labels, player, tracker, model };
}

/** Index of a fixture entry by predicate (for readable checkpoints). */
function entryIndex(pred: (e: (typeof demoConversation)[number]) => boolean): number {
  const i = demoConversation.findIndex(pred);
  if (i < 0) throw new Error('fixture entry not found');
  return i;
}

const T4_FINAL = entryIndex((e) => e.event.type === 'final' && e.event.turnId === 't4');
const T4_CORRECTION = entryIndex((e) => e.event.type === 'speaker-correction');
const MERGE = entryIndex((e) => e.event.type === 'speaker-merge');
const T5_FINAL = entryIndex((e) => e.event.type === 'final' && e.event.turnId === 't5');
const T6_FINAL = entryIndex((e) => e.event.type === 'final' && e.event.turnId === 't6');

function paneIds(model: ReturnType<ReturnType<typeof playFixture>['model']>): string[] {
  return model.panes.map((p) => p.speakerId);
}

describe('buildPaneModel — fixture-replay checkpoints', () => {
  it('creates panes in first-FINALIZED order, newest last', () => {
    const { model } = playFixture(T5_FINAL);
    // A first, then B, then C (via correction), then E — order of first
    // FINALIZED appearance.
    expect(paneIds(model())).toEqual([A, 'aai-B', C, E]);
  });

  it('never creates a pane from PENDING material alone (ghost speaker)', () => {
    const { model } = playFixture(); // full script
    const m = model();
    expect(paneIds(m)).not.toContain(DEMO_SPEAKERS.GHOST);
    // …but the ghost's words are in the tail strip.
    expect(m.tail.map((w) => w.text)).toContain('billing');
  });

  it('keeps a PENDING turn-final in the tail strip, not in any pane', () => {
    const { model } = playFixture(T4_FINAL);
    const m = model();
    expect(paneIds(m)).toEqual([A, 'aai-B']); // no C yet
    expect(m.tail.map((w) => w.text)).toContain('Perfecto,');
    for (const pane of m.panes) {
      expect(pane.lines.some((l) => l.segments.some((s) => s.text.includes('Perfecto')))).toBe(
        false,
      );
    }
  });

  it('resolution moves words strip→pane, creating the pane at that moment', () => {
    const { model } = playFixture(T4_CORRECTION);
    const m = model();
    expect(paneIds(m)).toEqual([A, 'aai-B', C]); // C's pane appears NOW
    expect(m.tail.map((w) => w.text)).not.toContain('Perfecto,');
    const paneC = m.panes.find((p) => p.speakerId === C)!;
    expect(paneC.lines[0].segments.map((s) => s.text).join(' ')).toContain('Perfecto');
    expect(paneC.name).toBe('Speaker 3');
  });

  it('tail strip words are in arrival order with the freshest material marked', () => {
    const { model } = playFixture(); // full script: ghost t9 then partial t10 (A has a pane → interim)
    const m = model();
    const texts = m.tail.map((w) => w.text);
    expect(texts.slice(0, 3)).toEqual(['…and', 'the', 'socket']);
    expect(m.tail[m.tail.length - 1].fresh).toBe(true);
  });

  it('merged speaker lines land at the merge target tail (append-only)', () => {
    const { model } = playFixture(MERGE);
    const m = model();
    // E's pane is gone; its line is now the LAST line of A's pane.
    expect(paneIds(m)).toEqual([A, 'aai-B', C]);
    const paneA = m.panes.find((p) => p.speakerId === A)!;
    const lastLine = paneA.lines[paneA.lines.length - 1];
    expect(lastLine.segments.map((s) => s.text).join(' ')).toContain("Je suis d'accord");
    // Existing lines did not reorder.
    expect(paneA.lines.map((l) => l.id)).toEqual(['t1', 't3', 't5']);
  });

  it('post-merge turns for the target append AFTER the merged-in lines', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    const tracker = createMergeSeqTracker(store, labels);
    const w = (speakerId: string, startMs: number, text: string): TranscriptWord[] =>
      text.split(' ').map((t, i) => ({
        text: t,
        speakerId,
        attribution: 'FINALIZED' as const,
        startMs: startMs + i * 300,
        endMs: startMs + i * 300 + 260,
      }));
    store.append({ kind: 'turn-final', turnId: 'a1', speakerId: 'A', attribution: 'FINALIZED', text: 'hello there', words: w('A', 0, 'hello there') });
    store.append({ kind: 'turn-final', turnId: 'e1', speakerId: 'E', attribution: 'FINALIZED', text: 'bonjour', words: w('E', 1000, 'bonjour') });
    labels.labelFor('A');
    labels.labelFor('E');
    labels.merge('E', 'A');
    store.append({ kind: 'turn-final', turnId: 'a2', speakerId: 'A', attribution: 'FINALIZED', text: 'after merge', words: w('A', 2000, 'after merge') });
    const m = buildPaneModel({ deltas: store.getDeltas(), labels, mergeSeqs: tracker.mergeSeqs });
    expect(m.panes).toHaveLength(1);
    expect(m.panes[0].lines.map((l) => l.id)).toEqual(['a1', 'e1', 'a2']);
  });

  it('relabel (vendor id retirement) keeps one pane with the surviving identity', () => {
    const { model } = playFixture(); // full script incl. relabel B→B2 and t7 under B2
    const m = model();
    const ids = paneIds(m);
    // Exactly one B-pane survives; both old and new turns are in it.
    expect(ids.filter((id) => id === B2 || id === 'aai-B')).toHaveLength(1);
    const paneB = m.panes.find((p) => p.speakerId === B2 || p.speakerId === 'aai-B')!;
    const text = paneB.lines.map((l) => l.segments.map((s) => s.text).join(' ')).join(' | ');
    expect(text).toContain('Agreed on the token server');
    expect(text).toContain('spike on the merge UX');
    expect(paneB.name).toBe('Speaker 2');
  });

  it('an in-flight partial for a known speaker renders as that pane trailing interim line', () => {
    const { model } = playFixture(); // full script ends with A's interim partial t10
    const m = model();
    const paneA = m.panes.find((p) => p.speakerId === A)!;
    const last = paneA.lines[paneA.lines.length - 1];
    expect(last.interim).toBe(true);
    expect(last.segments[0].text).toContain('So my proposal is:');
    // Interim material never appears in the tail once the speaker has a pane.
    expect(m.tail.map((w) => w.text)).not.toContain('proposal');
  });

  it('derives per-pane language meta from word language tags', () => {
    const { model } = playFixture(T6_FINAL);
    const m = model();
    const paneA = m.panes.find((p) => p.speakerId === A)!;
    expect(paneA.languages).toContain('EN');
    expect(paneA.languages).toContain('DE');
    const paneC = m.panes.find((p) => p.speakerId === C)!;
    expect(paneC.languages).toBe('ES · EN');
  });

  it('folds text-correction (batch repair) deltas in place', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    const words: TranscriptWord[] = [
      { text: 'helo', speakerId: 'A', attribution: 'FINALIZED', startMs: 0, endMs: 260 },
      { text: 'world', speakerId: 'A', attribution: 'FINALIZED', startMs: 300, endMs: 560 },
    ];
    store.append({ kind: 'turn-final', turnId: 't1', speakerId: 'A', attribution: 'FINALIZED', text: 'helo world', words });
    store.append({ kind: 'turn-final', turnId: 't2', speakerId: 'A', attribution: 'FINALIZED', text: 'second', words: [{ text: 'second', speakerId: 'A', attribution: 'FINALIZED', startMs: 1000, endMs: 1260 }] });
    store.append({ kind: 'text-correction', turnId: 't1', text: 'hello world', origin: 'batch-repair' });
    const m = buildPaneModel({ deltas: store.getDeltas(), labels });
    expect(m.panes[0].lines.map((l) => l.id)).toEqual(['t1', 't2']); // no reorder
    expect(m.panes[0].lines[0].segments).toEqual([{ text: 'hello world' }]);
  });

  it('renders mono timestamps from the first word offset', () => {
    expect(formatTimestamp(0)).toBe('0:00');
    expect(formatTimestamp(4_000)).toBe('0:04');
    expect(formatTimestamp(754_000)).toBe('12:34');
    const { model } = playFixture(T4_CORRECTION);
    const paneA = model().panes.find((p) => p.speakerId === A)!;
    expect(paneA.lines[0].timestamp).toBe('0:00');
    expect(paneA.lines[1].timestamp).toBe('0:04');
  });

  it('groups code-switch words into chip segments', () => {
    const words: TranscriptWord[] = [
      { text: 'ship', speakerId: 'A', attribution: 'FINALIZED', startMs: 0, endMs: 100 },
      { text: 'it', speakerId: 'A', attribution: 'FINALIZED', startMs: 100, endMs: 200 },
      { text: 'das', speakerId: 'A', attribution: 'FINALIZED', startMs: 200, endMs: 300, language: 'de' },
      { text: 'ist', speakerId: 'A', attribution: 'FINALIZED', startMs: 300, endMs: 400, language: 'de' },
      { text: 'done', speakerId: 'A', attribution: 'FINALIZED', startMs: 400, endMs: 500, language: 'en' },
    ];
    expect(wordsToSegments(words)).toEqual([
      { text: 'ship it' },
      { text: 'das ist', langTag: 'DE' },
      { text: 'done' },
    ]);
  });

  it('keeps pane accents stable when a later pane merges away', () => {
    const { model } = playFixture(); // full script
    const m = model();
    const byId = new Map(m.panes.map((p) => [p.speakerId, p.accentIndex]));
    expect(byId.get(A)).toBe(1);
    expect(byId.get(B2) ?? byId.get('aai-B')).toBe(2);
    expect(byId.get(C)).toBe(3);
  });

  it('end state: 3 panes (A incl. merged E, B2, C), ghost in tail, interim in A', () => {
    const { model } = playFixture();
    const m = model();
    expect(m.panes).toHaveLength(3);
    expect(m.panes.map((p) => p.name)).toEqual(['Speaker 1', 'Speaker 2', 'Speaker 3']);
  });
});

// ---- AIV-25 two-stream (Task 24): merged chronological fold + source badges

describe('buildPaneModel — two-stream sessions', () => {
  function twoStreamStore() {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    const append = (
      turnId: string,
      speakerId: string,
      startMs: number,
      source: 'mic' | 'tab',
      text: string,
    ) => {
      store.append({
        kind: 'turn-final',
        turnId,
        speakerId,
        attribution: 'FINALIZED',
        text,
        words: [
          { text, speakerId, attribution: 'FINALIZED', startMs, endMs: startMs + 300 },
        ],
        source,
      });
      labels.labelFor(speakerId);
    };
    return { store, labels, append };
  }

  it('panes carry a source badge from the speakerId prefix; single-stream panes do not', () => {
    const { store, labels, append } = twoStreamStore();
    append('mic:t0', 'mic:speaker_A', 0, 'mic', 'hello from mic');
    append('tab:t0', 'tab:speaker_A', 500, 'tab', 'hello from tab');
    const m = buildPaneModel({ deltas: store.getDeltas(), labels });
    expect(m.panes.map((p) => p.source)).toEqual(['mic', 'tab']);

    // Legacy single-stream: no prefix → no badge.
    const single = playFixture(0);
    for (const p of single.model().panes) expect(p.source).toBeUndefined();
  });

  it('mic:speaker_A and tab:speaker_A stay SEPARATE panes with distinct labels', () => {
    const { store, labels, append } = twoStreamStore();
    append('mic:t0', 'mic:speaker_A', 0, 'mic', 'local voice');
    append('tab:t0', 'tab:speaker_A', 400, 'tab', 'remote voice');
    const m = buildPaneModel({ deltas: store.getDeltas(), labels });
    expect(m.panes).toHaveLength(2);
    expect(m.panes[0].name).not.toBe(m.panes[1].name);
  });

  it('interleaves lines by wallclock time across sources despite skewed arrival order', () => {
    const { store, labels, append } = twoStreamStore();
    // Same speaker ids so all four land in two panes; appended out of
    // chronological order (fast tab socket, slow mic socket).
    append('tab:t0', 'tab:speaker_A', 600, 'tab', 'tab first reply');
    append('mic:t0', 'mic:speaker_A', 0, 'mic', 'mic opener');
    append('tab:t1', 'tab:speaker_A', 2400, 'tab', 'tab second reply');
    append('mic:t1', 'mic:speaker_A', 1500, 'mic', 'mic follow-up');
    const m = buildPaneModel({ deltas: store.getDeltas(), labels });

    // Pane ORDER follows chronological first-final: mic pane first even
    // though the tab turn ARRIVED first.
    expect(m.panes.map((p) => p.source)).toEqual(['mic', 'tab']);
    // Within each pane, lines are chronological.
    expect(m.panes[0].lines.map((l) => l.id)).toEqual(['mic:t0', 'mic:t1']);
    expect(m.panes[1].lines.map((l) => l.id)).toEqual(['tab:t0', 'tab:t1']);
    // Timestamps derive from the wallclock-offset word times.
    expect(m.panes[1].lines[1].timestamp).toBe('0:02');
  });

  it('single-source behavior is unchanged (fixture end state identical)', () => {
    const { model } = playFixture();
    const m = model();
    expect(m.panes).toHaveLength(3);
    expect(m.panes.map((p) => p.name)).toEqual(['Speaker 1', 'Speaker 2', 'Speaker 3']);
  });
});
