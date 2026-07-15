import { describe, it, expect } from 'vitest';
import {
  SpeechmaticsParser,
  mapResults,
  SPEECHMATICS_TRANSCRIPTION_CONFIG,
  type SMResult,
  type SMTranscriptMessage,
} from './speechmatics';

function wordResult(content: string, speaker: string, start: number, conf = 0.95): SMResult {
  return {
    type: 'word',
    start_time: start,
    end_time: start + 0.2,
    alternatives: [{ content, confidence: conf, speaker }],
  };
}

function punct(content: string, at: number): SMResult {
  return {
    type: 'punctuation',
    start_time: at,
    end_time: at,
    attaches_to: 'previous',
    is_eos: content === '.',
    alternatives: [{ content, confidence: 1 }],
  };
}

function addTranscript(
  results: SMResult[],
  transcript: string,
  partial = false,
): SMTranscriptMessage {
  return {
    message: partial ? 'AddPartialTranscript' : 'AddTranscript',
    format: '2.9',
    metadata: { start_time: results[0]?.start_time ?? 0, end_time: 1, transcript },
    results,
  };
}

describe('SPEECHMATICS_TRANSCRIPTION_CONFIG', () => {
  it('pins max_delay ~1s (latency comparison requirement)', () => {
    expect(SPEECHMATICS_TRANSCRIPTION_CONFIG.max_delay).toBe(1);
    expect(SPEECHMATICS_TRANSCRIPTION_CONFIG.max_delay_mode).toBe('flexible');
    expect(SPEECHMATICS_TRANSCRIPTION_CONFIG.diarization).toBe('speaker');
    expect(SPEECHMATICS_TRANSCRIPTION_CONFIG.enable_partials).toBe(true);
  });
});

describe('mapResults', () => {
  it('maps words with speaker + seconds→ms conversion', () => {
    const words = mapResults([wordResult('Hello', 'S1', 1.5)], false);
    expect(words).toEqual([
      {
        text: 'Hello',
        speakerId: 'S1',
        attribution: 'FINALIZED',
        startMs: 1500,
        endMs: 1700,
        confidence: 0.95,
      },
    ]);
  });

  it('attaches punctuation to the previous word', () => {
    const words = mapResults(
      [wordResult('Hello', 'S1', 0), punct(',', 0.2), wordResult('world', 'S1', 0.3), punct('.', 0.5)],
      false,
    );
    expect(words.map((w) => w.text)).toEqual(['Hello,', 'world.']);
  });

  it('treats UU (unidentified) speaker as PENDING/null', () => {
    const words = mapResults([wordResult('umm', 'UU', 0)], false);
    expect(words[0].speakerId).toBeNull();
    expect(words[0].attribution).toBe('PENDING');
  });

  it('marks all partial words PENDING while keeping the speaker estimate', () => {
    const words = mapResults([wordResult('Hello', 'S2', 0)], true);
    expect(words[0].attribution).toBe('PENDING');
    expect(words[0].speakerId).toBe('S2');
  });

  it('carries per-word language when present', () => {
    const r: SMResult = {
      type: 'word',
      start_time: 0,
      end_time: 0.2,
      alternatives: [{ content: 'hola', confidence: 0.9, speaker: 'S1', language: 'es' }],
    };
    expect(mapResults([r], false)[0].language).toBe('es');
  });

  it('skips results with no alternatives', () => {
    expect(mapResults([{ type: 'word', start_time: 0, end_time: 1 }], false)).toEqual([]);
  });
});

describe('SpeechmaticsParser', () => {
  it('maps RecognitionStarted to session open with id', () => {
    const p = new SpeechmaticsParser();
    expect(p.handleMessage({ message: 'RecognitionStarted', id: 'abc' })).toEqual([
      { type: 'session', state: 'open', sessionId: 'abc' },
    ]);
  });

  it('maps EndOfTranscript to session closed', () => {
    const p = new SpeechmaticsParser();
    expect(p.handleMessage({ message: 'EndOfTranscript' })).toEqual([
      { type: 'session', state: 'closed' },
    ]);
  });

  it('maps Error to a fatal error event', () => {
    const p = new SpeechmaticsParser();
    const [e] = p.handleMessage({
      message: 'Error',
      type: 'invalid_audio_type',
      reason: 'bad encoding',
    });
    expect(e.type).toBe('error');
    if (e.type === 'error') {
      expect(e.fatal).toBe(true);
      expect(e.error.message).toContain('invalid_audio_type');
    }
  });

  it('AddPartialTranscript → partial for the current open segment', () => {
    const p = new SpeechmaticsParser();
    const [e] = p.handleMessage(addTranscript([wordResult('Hel', 'S1', 0)], 'Hel', true));
    expect(e).toMatchObject({ type: 'partial', turnId: 'seg_0' });
    if (e.type === 'partial') expect(e.words[0].attribution).toBe('PENDING');
  });

  it('AddTranscript closes a segment; subsequent partials belong to the next', () => {
    const p = new SpeechmaticsParser();
    const [fin] = p.handleMessage(
      addTranscript(
        [wordResult('Hello', 'S1', 0), punct('.', 0.2)],
        'Hello.',
      ),
    );
    expect(fin).toMatchObject({ type: 'final', turnId: 'seg_0', text: 'Hello.' });
    const [nextPartial] = p.handleMessage(
      addTranscript([wordResult('And', 'S2', 1)], 'And', true),
    );
    expect(nextPartial).toMatchObject({ type: 'partial', turnId: 'seg_1' });
  });

  it('silence-only AddTranscript (no words) emits nothing and keeps the segment id', () => {
    const p = new SpeechmaticsParser();
    expect(p.handleMessage(addTranscript([], ''))).toEqual([]);
    const [fin] = p.handleMessage(addTranscript([wordResult('Hi', 'S1', 2)], 'Hi'));
    expect(fin).toMatchObject({ type: 'final', turnId: 'seg_0' });
  });

  it('ignores AudioAdded/Info messages', () => {
    const p = new SpeechmaticsParser();
    expect(p.handleMessage({ message: 'AudioAdded', seq_no: 3 })).toEqual([]);
    expect(p.handleMessage({ message: 'Info' })).toEqual([]);
  });

  it('handles a realistic two-speaker exchange end-to-end', () => {
    const p = new SpeechmaticsParser();
    const events = [
      ...p.handleMessage({ message: 'RecognitionStarted', id: 's' }),
      ...p.handleMessage(addTranscript([wordResult('I', 'S1', 0)], 'I', true)),
      ...p.handleMessage(
        addTranscript(
          [wordResult('I', 'S1', 0), wordResult('agree', 'S1', 0.3), punct('.', 0.5)],
          'I agree.',
        ),
      ),
      ...p.handleMessage(
        addTranscript(
          [wordResult('No', 'S2', 1), punct('.', 1.2)],
          'No.',
        ),
      ),
      ...p.handleMessage({ message: 'EndOfTranscript' }),
    ];
    const finals = events.filter((e) => e.type === 'final');
    expect(finals).toHaveLength(2);
    expect(finals[0]).toMatchObject({ turnId: 'seg_0', text: 'I agree.' });
    expect(finals[1]).toMatchObject({ turnId: 'seg_1', text: 'No.' });
    if (finals[1].type === 'final') expect(finals[1].words[0].speakerId).toBe('S2');
  });
});
