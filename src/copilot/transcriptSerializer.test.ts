import { describe, expect, it } from 'vitest';
import { serializeTranscript } from './transcriptSerializer';
import { createFixtureSource } from './fixtureSource';
import type { CopilotLabels, TranscriptEntry } from './types';

const entries: TranscriptEntry[] = [
  { speakerId: 'a', text: 'hello there' },
  { speakerId: 'b', text: 'hi' },
  { speakerId: 'a', text: 'propongo empezar mañana', language: 'es' },
];

function staticLabels(map: Record<string, string>): CopilotLabels {
  return { labelFor: (id) => map[id] ?? 'Speaker ?' };
}

describe('serializeTranscript', () => {
  it('emits one "Label: text" line per entry in conversation order', () => {
    const out = serializeTranscript(entries, staticLabels({ a: 'Speaker 1', b: 'Speaker 2' }));
    expect(out).toBe('Speaker 1: hello there\nSpeaker 2: hi\nSpeaker 1: propongo empezar mañana');
  });

  it('is deterministic: identical input yields byte-identical output', () => {
    const labels = staticLabels({ a: 'Speaker 1', b: 'Speaker 2' });
    expect(serializeTranscript(entries, labels)).toBe(serializeTranscript(entries, labels));
  });

  it('uses labels CURRENT at call time (renames show up on next serialize)', () => {
    const map: Record<string, string> = { a: 'Speaker 1', b: 'Speaker 2' };
    const labels = staticLabels(map);
    const before = serializeTranscript(entries, labels);
    expect(before).toContain('Speaker 1: hello there');
    map.a = 'Dana';
    const after = serializeTranscript(entries, labels);
    expect(after).toContain('Dana: hello there');
    expect(after).toContain('Dana: propongo empezar mañana');
  });

  it('appending entries with unchanged labels keeps the previous output as a byte prefix', () => {
    const labels = staticLabels({ a: 'Speaker 1', b: 'Speaker 2' });
    const before = serializeTranscript(entries, labels);
    const appended = [...entries, { speakerId: 'b', text: 'de acuerdo' }];
    const after = serializeTranscript(appended, labels);
    expect(after.startsWith(before)).toBe(true);
    expect(after).toBe(`${before}\nSpeaker 2: de acuerdo`);
  });

  it('passes multilingual text through untouched', () => {
    const out = serializeTranscript(
      [{ speakerId: 'a', text: '¿Qué latencia midió el equipo — こんにちは?' }],
      staticLabels({ a: 'Speaker 1' }),
    );
    expect(out).toBe('Speaker 1: ¿Qué latencia midió el equipo — こんにちは?');
  });

  it('serializes an empty source to an empty string', () => {
    expect(serializeTranscript([], staticLabels({}))).toBe('');
  });
});

describe('createFixtureSource labels', () => {
  it('auto-numbers speakers in first-appearance order', () => {
    const source = createFixtureSource(entries);
    expect(source.labels.labelFor('a')).toBe('Speaker 1');
    expect(source.labels.labelFor('b')).toBe('Speaker 2');
    expect(source.labels.labelFor('never-seen')).toBe('Speaker ?');
  });
});
