import { describe, it, expect } from 'vitest';
import {
  transcriptToMarkdown,
  transcriptBodyMarkdown,
  formatDuration,
} from './markdown';
import { createTranscriptStore, type TranscriptStore } from '../transcript/store';
import { createSpeakerLabelMap } from '../transcript/speakers';
import type { TranscriptWord } from '../vendor/types';

function words(speakerId: string | null, text: string, startMs = 0): TranscriptWord[] {
  return text.split(' ').map((t, i) => ({
    text: t,
    speakerId,
    attribution: speakerId === null ? 'PENDING' : 'FINALIZED',
    startMs: startMs + i * 100,
    endMs: startMs + i * 100 + 90,
  }));
}

function appendTurn(
  store: TranscriptStore,
  turnId: string,
  speakerId: string | null,
  text: string,
): void {
  store.append({
    kind: 'turn-final',
    turnId,
    speakerId,
    attribution: speakerId === null ? 'PENDING' : 'FINALIZED',
    text,
    words: words(speakerId, text),
  });
}

const META = { startedAt: Date.UTC(2026, 6, 15, 12, 0, 0), durationMs: 83_000 };

describe('formatDuration', () => {
  it('renders h:mm:ss with zero-padded minutes/seconds', () => {
    expect(formatDuration(0)).toBe('0:00:00');
    expect(formatDuration(83_000)).toBe('0:01:23');
    expect(formatDuration(3_600_000 + 5_000)).toBe('1:00:05');
    expect(formatDuration(10 * 3_600_000 + 59 * 60_000 + 59_000)).toBe('10:59:59');
  });

  it('clamps negatives to zero', () => {
    expect(formatDuration(-500)).toBe('0:00:00');
  });
});

describe('transcriptToMarkdown', () => {
  it('renders header fields: ISO date, h:mm:ss duration, speaker count', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    appendTurn(store, 't0', 'A', 'Hello there.');
    appendTurn(store, 't1', 'B', 'Hi.');

    const md = transcriptToMarkdown(store.getDeltas(), labels, META);
    expect(md).toContain('# AIVoice Transcript');
    expect(md).toContain('- **Date:** 2026-07-15T12:00:00.000Z');
    expect(md).toContain('- **Duration:** 0:01:23');
    expect(md).toContain('- **Speakers:** 2');
  });

  it('groups chronological turns under ## sections; consecutive same-speaker turns share one', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    appendTurn(store, 't0', 'A', 'First from A.');
    appendTurn(store, 't1', 'A', 'Second from A.');
    appendTurn(store, 't2', 'B', 'From B.');
    appendTurn(store, 't3', 'A', 'Back to A.');

    const body = transcriptBodyMarkdown(store.getDeltas(), labels);
    expect(body).toBe(
      [
        '## Speaker 1',
        'First from A.',
        'Second from A.',
        '## Speaker 2',
        'From B.',
        '## Speaker 1',
        'Back to A.',
      ].join('\n\n'),
    );
  });

  it('preserves chronological (append) order regardless of speaker', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    appendTurn(store, 't0', 'B', 'B speaks first.');
    appendTurn(store, 't1', 'A', 'Then A.');

    const body = transcriptBodyMarkdown(store.getDeltas(), labels);
    expect(body.indexOf('B speaks first.')).toBeLessThan(body.indexOf('Then A.'));
    // B appeared first → auto-label "Speaker 1".
    expect(body.startsWith('## Speaker 1')).toBe(true);
  });

  it('reflects renames via current labels', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    appendTurn(store, 't0', 'A', 'Hello.');
    labels.rename('A', 'Alice');

    const md = transcriptToMarkdown(store.getDeltas(), labels, META);
    expect(md).toContain('## Alice');
    expect(md).not.toContain('## Speaker 1');
  });

  it('folds merges: merged-away speaker renders under target label and collapses the count', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    appendTurn(store, 't0', 'A', 'From A.');
    appendTurn(store, 't1', 'B', 'From B.');
    labels.labelFor('A');
    labels.labelFor('B');
    labels.merge('B', 'A');

    const md = transcriptToMarkdown(store.getDeltas(), labels, META);
    expect(md).toContain('- **Speakers:** 1');
    // Both turns now share one section under A's label.
    expect(md).toContain('## Speaker 1\n\nFrom A.\n\nFrom B.');
    expect(md).not.toContain('## Speaker 2');
  });

  it('re-attributes speaker-correction deltas BEFORE grouping', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    appendTurn(store, 't0', 'A', 'Really from B.');
    appendTurn(store, 't1', 'B', 'Definitely B.');
    store.append({ kind: 'speaker-correction', turnId: 't0', speakerId: 'B' });

    const body = transcriptBodyMarkdown(store.getDeltas(), labels);
    // Both lines are now B's → one shared section, and A never appears.
    const sections = body.split('\n\n').filter((p) => p.startsWith('## '));
    expect(sections).toHaveLength(1);
    const md = transcriptToMarkdown(store.getDeltas(), labels, META);
    expect(md).toContain('- **Speakers:** 1');
  });

  it('resolves a PENDING turn via a later correction; unresolved PENDING renders "Speaker ?" and is not counted', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    appendTurn(store, 't0', 'A', 'Attributed.');
    appendTurn(store, 't1', null, 'Still attributing.');
    appendTurn(store, 't2', null, 'Resolved later.');
    store.append({ kind: 'speaker-correction', turnId: 't2', speakerId: 'A' });

    const md = transcriptToMarkdown(store.getDeltas(), labels, META);
    expect(md).toContain('## Speaker ?');
    expect(md).toContain('- **Speakers:** 1'); // only A counts
    // t2 folded into A before grouping.
    expect(md).toContain('Resolved later.');
    const body = transcriptBodyMarkdown(store.getDeltas(), labels);
    expect(body.split('## Speaker ?')).toHaveLength(2); // exactly one PENDING section
  });

  it('folds text-correction deltas (rewrites the turn text)', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    appendTurn(store, 't0', 'A', 'Teh original.');
    store.append({
      kind: 'text-correction',
      turnId: 't0',
      text: 'The original.',
      origin: 'batch-repair',
    });

    const body = transcriptBodyMarkdown(store.getDeltas(), labels);
    expect(body).toContain('The original.');
    expect(body).not.toContain('Teh original.');
  });

  it('tolerates unknown future correction kinds without throwing', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    appendTurn(store, 't0', 'A', 'Hello.');
    const deltas = [
      ...store.getDeltas(),
      // A hypothetical future correction kind (e.g. from a newer session doc).
      { seq: 99, at: Date.now(), kind: 'punctuation-correction', turnId: 't0', text: 'Hello!' },
      // And one with no recognizable payload — must be ignored.
      { seq: 100, at: Date.now(), kind: 'mystery', turnId: 't0' },
    ] as unknown as readonly import('../transcript/store').TranscriptDelta[];

    const body = transcriptBodyMarkdown(deltas, labels);
    expect(body).toContain('Hello!'); // text folded by shape
    expect(body).toContain('## Speaker 1');
  });

  it('mid-session output is prefix-equivalent to post-stop output (unchanged labels)', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    appendTurn(store, 't0', 'A', 'One.');
    appendTurn(store, 't1', 'B', 'Two.');
    const midBody = transcriptBodyMarkdown(store.getDeltas(), labels);

    appendTurn(store, 't2', 'B', 'Three.');
    appendTurn(store, 't3', 'A', 'Four.');
    const finalBody = transcriptBodyMarkdown(store.getDeltas(), labels);

    expect(finalBody.startsWith(midBody)).toBe(true);
  });

  it('is deterministic and leaves inputs untouched', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    appendTurn(store, 't0', 'A', 'Hello.');
    store.append({ kind: 'speaker-correction', turnId: 't0', speakerId: 'B' });

    const a = transcriptToMarkdown(store.getDeltas(), labels, META);
    const b = transcriptToMarkdown(store.getDeltas(), labels, META);
    expect(a).toBe(b);
    // Store deltas are frozen — folding never mutated them (would throw in strict mode).
    expect(store.getDeltas().every((d) => Object.isFrozen(d))).toBe(true);
  });

  it('renders an empty transcript as header only', () => {
    const md = transcriptToMarkdown([], createSpeakerLabelMap(), META);
    expect(md).toContain('- **Speakers:** 0');
    expect(md).not.toContain('## ');
  });
});

// ---- AIV-25 two-stream (Task 24): source tags + merged chronological order

describe('two-stream export', () => {
  it('tags section headers with · Mic / · Tab and merges by wallclock order', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    // Appended out of chronological order (skewed socket latencies).
    store.append({
      kind: 'turn-final',
      turnId: 'tab:t0',
      speakerId: 'tab:speaker_A',
      attribution: 'FINALIZED',
      text: 'remote reply',
      words: words('tab:speaker_A', 'remote reply', 900),
      source: 'tab',
    });
    store.append({
      kind: 'turn-final',
      turnId: 'mic:t0',
      speakerId: 'mic:speaker_A',
      attribution: 'FINALIZED',
      text: 'local opener',
      words: words('mic:speaker_A', 'local opener', 0),
      source: 'mic',
    });
    labels.labelFor('mic:speaker_A');
    labels.labelFor('tab:speaker_A');

    const body = transcriptBodyMarkdown(store.getDeltas(), labels);
    // Chronological: mic turn first despite arriving second; both tagged.
    expect(body.indexOf('local opener')).toBeLessThan(body.indexOf('remote reply'));
    expect(body).toContain('· Tab');
    expect(body).toContain('· Mic');
    // Distinct labels for the two prefixed ids (no collision).
    const md = transcriptToMarkdown(store.getDeltas(), labels, META);
    expect(md).toContain('**Speakers:** 2');
  });

  it('single-stream export carries NO source tags (unchanged)', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    appendTurn(store, 't1', 'A', 'hello world');
    const body = transcriptBodyMarkdown(store.getDeltas(), labels);
    expect(body).not.toContain('· Mic');
    expect(body).not.toContain('· Tab');
  });
});
