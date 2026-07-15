import { describe, it, expect } from 'vitest';
import { SonioxParser, type SonioxResponse, type SonioxToken } from './soniox';

function tok(
  text: string,
  isFinal: boolean,
  speaker?: string,
  startMs = 0,
  conf = 0.97,
): SonioxToken {
  return {
    text,
    start_ms: startMs,
    end_ms: startMs + 120,
    confidence: conf,
    is_final: isFinal,
    ...(speaker !== undefined ? { speaker } : {}),
  };
}

function resp(tokens: SonioxToken[], extra: Partial<SonioxResponse> = {}): SonioxResponse {
  return { tokens, final_audio_proc_ms: 0, total_audio_proc_ms: 0, ...extra };
}

describe('SonioxParser', () => {
  it('emits session open on the first response', () => {
    const p = new SonioxParser();
    const events = p.handleMessage(resp([]));
    expect(events).toEqual([{ type: 'session', state: 'open' }]);
    // only once
    expect(p.handleMessage(resp([]))).toEqual([]);
  });

  it('maps error responses to fatal error events', () => {
    const p = new SonioxParser();
    const [e] = p.handleMessage(
      resp([], { error_code: 503, error_type: 'service_unavailable', error_message: 'boom' }),
    );
    expect(e.type).toBe('error');
    if (e.type === 'error') {
      expect(e.fatal).toBe(true);
      expect(e.error.message).toContain('503');
      expect(e.error.message).toContain('boom');
    }
  });

  it('emits provisional tokens as partials with PENDING attribution', () => {
    const p = new SonioxParser();
    p.handleMessage(resp([]));
    const [e] = p.handleMessage(resp([tok(' Hel', false, '1', 100)]));
    expect(e).toMatchObject({ type: 'partial', turnId: 'seg_0' });
    if (e.type === 'partial') {
      expect(e.words).toEqual([
        {
          text: 'Hel',
          speakerId: '1',
          attribution: 'PENDING',
          startMs: 100,
          endMs: 220,
          confidence: 0.97,
        },
      ]);
    }
  });

  it('stitches subword tokens into words (leading space starts a word)', () => {
    const p = new SonioxParser();
    p.handleMessage(resp([]));
    const [e] = p.handleMessage(
      resp([tok(' tran', false, '1', 0), tok('scribe', false, '1', 120)]),
    );
    if (e.type === 'partial') {
      expect(e.words).toHaveLength(1);
      expect(e.words[0].text).toBe('transcribe');
      expect(e.words[0].endMs).toBe(240);
    } else {
      throw new Error('expected partial');
    }
  });

  it('closes a segment on sentence-final punctuation', () => {
    const p = new SonioxParser();
    p.handleMessage(resp([]));
    const events = p.handleMessage(
      resp([tok(' Hello', true, '1', 0), tok(' world.', true, '1', 200)]),
    );
    const finals = events.filter((e) => e.type === 'final');
    expect(finals).toHaveLength(1);
    expect(finals[0]).toMatchObject({ type: 'final', turnId: 'seg_0', text: 'Hello world.' });
    if (finals[0].type === 'final') {
      expect(finals[0].words.every((w) => w.attribution === 'FINALIZED')).toBe(true);
      expect(finals[0].words.every((w) => w.speakerId === '1')).toBe(true);
    }
  });

  it('closes a segment when the speaker changes mid-stream', () => {
    const p = new SonioxParser();
    p.handleMessage(resp([]));
    const events = p.handleMessage(
      resp([tok(' Yes', true, '1', 0), tok(' However', true, '2', 500)]),
    );
    const finals = events.filter((e) => e.type === 'final');
    expect(finals).toHaveLength(1);
    if (finals[0].type === 'final') {
      expect(finals[0].turnId).toBe('seg_0');
      expect(finals[0].words.map((w) => w.speakerId)).toEqual(['1']);
    }
    // The speaker-2 word stays in the open segment; finished flushes it as seg_1.
    const flush = p.handleMessage(resp([], { finished: true }));
    const [fin, closed] = flush;
    expect(fin).toMatchObject({ type: 'final', turnId: 'seg_1' });
    if (fin.type === 'final') expect(fin.words[0].speakerId).toBe('2');
    expect(closed).toEqual({ type: 'session', state: 'closed' });
  });

  it('final tokens without a speaker label stay PENDING (diarization not committed)', () => {
    const p = new SonioxParser();
    p.handleMessage(resp([]));
    const events = p.handleMessage(resp([tok(' Hi.', true)]));
    const finals = events.filter((e) => e.type === 'final');
    expect(finals).toHaveLength(1);
    if (finals[0].type === 'final') {
      expect(finals[0].words[0].speakerId).toBeNull();
      expect(finals[0].words[0].attribution).toBe('PENDING');
    }
  });

  it('finished with no open words only emits session closed', () => {
    const p = new SonioxParser();
    p.handleMessage(resp([]));
    expect(p.handleMessage(resp([], { finished: true }))).toEqual([
      { type: 'session', state: 'closed' },
    ]);
  });

  it('handles the documented canned response shape end-to-end', () => {
    // Exact shape from the Soniox WebSocket docs (read 2026-07-15) —
    // field names unverified live (no key), see soniox.ts header.
    const canned: SonioxResponse = {
      tokens: [
        { text: 'Hello', start_ms: 600, end_ms: 760, confidence: 0.97, is_final: true, speaker: '1' },
      ],
      final_audio_proc_ms: 760,
      total_audio_proc_ms: 880,
    };
    const p = new SonioxParser();
    const events = p.handleMessage(canned);
    expect(events[0]).toEqual({ type: 'session', state: 'open' });
    // 'Hello' has no terminal punctuation → held open until finished.
    const flush = p.handleMessage({ tokens: [], finished: true });
    expect(flush[0]).toMatchObject({ type: 'final', turnId: 'seg_0', text: 'Hello' });
    if (flush[0].type === 'final') {
      expect(flush[0].words[0]).toMatchObject({
        text: 'Hello',
        speakerId: '1',
        attribution: 'FINALIZED',
        startMs: 600,
        endMs: 760,
      });
    }
  });
});
