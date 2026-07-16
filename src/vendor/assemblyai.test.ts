import { describe, it, expect } from 'vitest';
import { AssemblyAITurnParser, type AAITurnMessage, type AAIWord } from './assemblyai';
import type { TranscriptEvent } from './types';

function word(text: string, speaker: string | null, start = 0): AAIWord {
  return { text, start, end: start + 100, speaker };
}

function turn(
  turnOrder: number,
  words: AAIWord[],
  endOfTurn: boolean,
  transcript = words.map((w) => w.text).join(' '),
): AAITurnMessage {
  return { type: 'Turn', turn_order: turnOrder, transcript, end_of_turn: endOfTurn, words };
}

describe('AssemblyAITurnParser', () => {
  it('maps Begin/Termination to session events', () => {
    const p = new AssemblyAITurnParser();
    expect(p.handleMessage({ type: 'Begin', id: 'sess_1' })).toEqual([
      { type: 'session', state: 'open', sessionId: 'sess_1' },
    ]);
    expect(p.handleMessage({ type: 'Termination' })).toEqual([
      { type: 'session', state: 'closed' },
    ]);
  });

  it('emits partial for in-flight turns, growing per turnId', () => {
    const p = new AssemblyAITurnParser();
    const first = p.handleMessage(turn(0, [word('Hello', 'A')], false));
    expect(first).toEqual([
      {
        type: 'partial',
        turnId: 'turn_0',
        words: [
          {
            text: 'Hello',
            speakerId: 'A',
            attribution: 'FINALIZED',
            startMs: 0,
            endMs: 100,
          },
        ],
      },
    ]);
    const second = p.handleMessage(
      turn(0, [word('Hello', 'A', 0), word('world', 'A', 100)], false),
    );
    expect(second[0].type).toBe('partial');
    expect((second[0] as { words: unknown[] }).words).toHaveLength(2);
  });

  it('emits final with text on end_of_turn', () => {
    const p = new AssemblyAITurnParser();
    const events = p.handleMessage(turn(0, [word('Hello', 'A')], true));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'final', turnId: 'turn_0', text: 'Hello' });
  });

  it('maps the vendor PENDING sentinel (and null) to attribution PENDING with null speakerId', () => {
    const p = new AssemblyAITurnParser();
    const events = p.handleMessage(
      turn(0, [word('Hmm', 'PENDING'), word('yes', null), word('sure', 'B')], false),
    );
    const words = (events[0] as { words: Array<{ speakerId: string | null; attribution: string }> })
      .words;
    expect(words[0]).toMatchObject({ speakerId: null, attribution: 'PENDING' });
    expect(words[1]).toMatchObject({ speakerId: null, attribution: 'PENDING' });
    expect(words[2]).toMatchObject({ speakerId: 'B', attribution: 'FINALIZED' });
  });

  it('pending → finalized on a re-sent final turn emits speaker-correction', () => {
    const p = new AssemblyAITurnParser();
    p.handleMessage(turn(0, [word('Hi', 'PENDING')], true));
    const events = p.handleMessage(turn(0, [word('Hi', 'A')], true));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'speaker-correction', turnId: 'turn_0' });
    const words = (events[0] as { words: Array<{ speakerId: string | null }> }).words;
    expect(words[0]).toMatchObject({ speakerId: 'A', attribution: 'FINALIZED' });
  });

  it('re-sent final with identical attribution emits nothing', () => {
    const p = new AssemblyAITurnParser();
    p.handleMessage(turn(0, [word('Hi', 'A')], true));
    expect(p.handleMessage(turn(0, [word('Hi', 'A')], true))).toEqual([]);
  });

  it('late speaker re-attribution emits speaker-correction', () => {
    const p = new AssemblyAITurnParser();
    p.handleMessage(turn(0, [word('one', 'A'), word('two', 'A', 100)], true));
    p.handleMessage(turn(1, [word('three', 'A')], true)); // A keeps other words
    const events = p.handleMessage(turn(0, [word('one', 'B'), word('two', 'B', 100)], true));
    expect(events.map((e) => e.type)).toEqual(['speaker-correction']);
  });

  it('synthesizes speaker-merge on wholesale re-attribution of one speaker to another', () => {
    const p = new AssemblyAITurnParser();
    // C's only words live in turn 0; a correction moves all of them to A.
    p.handleMessage(turn(0, [word('mm', 'C'), word('hmm', 'C', 100)], true));
    p.handleMessage(turn(1, [word('hello', 'A')], true));
    const events = p.handleMessage(turn(0, [word('mm', 'A'), word('hmm', 'A', 100)], true));
    expect(events.map((e) => e.type)).toEqual(['speaker-correction', 'speaker-merge']);
    expect(events[1]).toEqual({ type: 'speaker-merge', fromId: 'C', intoId: 'A' });
  });

  it('does NOT synthesize speaker-merge while the old speaker still owns other words', () => {
    const p = new AssemblyAITurnParser();
    p.handleMessage(turn(0, [word('mm', 'C')], true));
    p.handleMessage(turn(1, [word('more', 'C')], true)); // C owns words elsewhere
    const events = p.handleMessage(turn(0, [word('mm', 'A')], true));
    expect(events.map((e) => e.type)).toEqual(['speaker-correction']);
  });

  it('synthesizes each merge only once', () => {
    const p = new AssemblyAITurnParser();
    p.handleMessage(turn(0, [word('mm', 'C')], true));
    p.handleMessage(turn(1, [word('hmm', 'C')], true));
    p.handleMessage(turn(2, [word('hi', 'A')], true));
    const first = p.handleMessage(turn(0, [word('mm', 'A')], true));
    // C still owns turn 1 words → no merge yet
    expect(first.map((e) => e.type)).toEqual(['speaker-correction']);
    const second = p.handleMessage(turn(1, [word('hmm', 'A')], true));
    expect(second.map((e) => e.type)).toEqual(['speaker-correction', 'speaker-merge']);
    // replaying the same correction again yields no duplicate merge
    const third = p.handleMessage(turn(1, [word('hmm', 'A')], true));
    expect(third).toEqual([]);
  });

  it('ignores unknown message shapes and non-Turn noise', () => {
    const p = new AssemblyAITurnParser();
    expect(
      p.handleMessage({ type: 'SomethingElse' } as unknown as Parameters<
        AssemblyAITurnParser['handleMessage']
      >[0]),
    ).toEqual([]);
  });

  it('carries confidence and language through to TranscriptWord when present', () => {
    const p = new AssemblyAITurnParser();
    const events = p.handleMessage(
      turn(0, [{ ...word('hola', 'A'), confidence: 0.93, language: 'es' }], true),
    );
    const w = (events[0] as Extract<TranscriptEvent, { type: 'final' }>).words[0];
    expect(w.confidence).toBe(0.93);
    expect(w.language).toBe('es');
  });

  // ---- post-final text refinement (review Major 5) ---------------------------

  it('re-sent final with same speakers but refined text emits text-correction', () => {
    const p = new AssemblyAITurnParser();
    p.handleMessage(turn(0, [word('twenty', 'A'), word('percent', 'A', 100)], true));
    const events = p.handleMessage(turn(0, [word('twenty', 'A'), word('percent.', 'A', 100)], true));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'text-correction',
      turnId: 'turn_0',
      text: 'twenty percent.',
    });
  });

  it('re-sent final with a changed transcript string (same words) emits text-correction', () => {
    const p = new AssemblyAITurnParser();
    p.handleMessage(turn(0, [word('hello', 'A')], true, 'hello'));
    const events = p.handleMessage(turn(0, [word('hello', 'A')], true, 'Hello.'));
    expect(events).toEqual([
      expect.objectContaining({ type: 'text-correction', turnId: 'turn_0', text: 'Hello.' }),
    ]);
  });

  it('re-sent final with added words emits text-correction (word-shape change)', () => {
    const p = new AssemblyAITurnParser();
    p.handleMessage(turn(0, [word('hello', 'A')], true, 'hello there'));
    const events = p.handleMessage(
      turn(0, [word('hello', 'A'), word('there', 'A', 100)], true, 'hello there'),
    );
    expect(events.map((e) => e.type)).toEqual(['text-correction']);
  });

  it('text AND speaker change on a re-sent final emits both corrections', () => {
    const p = new AssemblyAITurnParser();
    p.handleMessage(turn(0, [word('hi', 'PENDING')], true, 'hi'));
    const events = p.handleMessage(turn(0, [word('Hi.', 'A')], true, 'Hi.'));
    expect(events.map((e) => e.type)).toEqual(['text-correction', 'speaker-correction']);
  });

  it('timestamp-only jitter on a re-sent final emits nothing', () => {
    const p = new AssemblyAITurnParser();
    p.handleMessage(turn(0, [word('hi', 'A', 0)], true));
    expect(p.handleMessage(turn(0, [word('hi', 'A', 20)], true))).toEqual([]);
  });

  it('the same refined text re-sent twice emits text-correction only once', () => {
    const p = new AssemblyAITurnParser();
    p.handleMessage(turn(0, [word('hello', 'A')], true, 'hello'));
    p.handleMessage(turn(0, [word('hello', 'A')], true, 'Hello.'));
    expect(p.handleMessage(turn(0, [word('hello', 'A')], true, 'Hello.'))).toEqual([]);
  });
});
