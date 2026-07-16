// @vitest-environment jsdom
/**
 * Two-stream capture unit tests (AIV-25 stretch, Task 24):
 *  - tagTranscriptEvent: per-source id prefixing + wallclock offsetting (pure);
 *  - requestTabAudio over a mocked getDisplayMedia: video track stopped
 *    immediately, denial → TabCaptureDeniedError, missing audio track →
 *    TabAudioUnavailableError;
 *  - startTabPipeline over faked AudioContext/worklet: frames flow, stop()
 *    releases everything, the track's 'ended' (user stops sharing) fires
 *    onEnded exactly once.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  requestTabAudio,
  startTabPipeline,
  tagTranscriptEvent,
  TabCaptureDeniedError,
  TabAudioUnavailableError,
} from './two-stream';
import type { TranscriptEvent, TranscriptWord } from '../vendor/types';

function word(text: string, speakerId: string | null, startMs: number): TranscriptWord {
  return {
    text,
    speakerId,
    attribution: speakerId === null ? 'PENDING' : 'FINALIZED',
    startMs,
    endMs: startMs + 100,
  };
}

describe('tagTranscriptEvent', () => {
  const OPTS = { source: 'tab' as const, offsetMs: 3000 };

  it('prefixes turnId + speakerIds and offsets word times on final events', () => {
    const e: TranscriptEvent = {
      type: 'final',
      turnId: 'turn_0',
      text: 'hello there',
      words: [word('hello', 'speaker_A', 0), word('there', 'speaker_A', 120)],
    };
    const tagged = tagTranscriptEvent(e, OPTS);
    if (tagged.type !== 'final') throw new Error('type changed');
    expect(tagged.turnId).toBe('tab:turn_0');
    expect(tagged.words.map((w) => w.speakerId)).toEqual(['tab:speaker_A', 'tab:speaker_A']);
    expect(tagged.words.map((w) => w.startMs)).toEqual([3000, 3120]);
    expect(tagged.words.map((w) => w.endMs)).toEqual([3100, 3220]);
    // Pure — the input event is untouched.
    expect(e.turnId).toBe('turn_0');
    expect(e.words[0].speakerId).toBe('speaker_A');
    expect(e.words[0].startMs).toBe(0);
  });

  it('keeps null speakerIds null (PENDING words never get a prefix)', () => {
    const tagged = tagTranscriptEvent(
      { type: 'partial', turnId: 'turn_1', words: [word('um', null, 40)] },
      OPTS,
    );
    if (tagged.type !== 'partial') throw new Error('type changed');
    expect(tagged.turnId).toBe('tab:turn_1');
    expect(tagged.words[0].speakerId).toBeNull();
    expect(tagged.words[0].startMs).toBe(3040);
  });

  it('prefixes speaker-correction words and both sides of merge/relabel', () => {
    const corr = tagTranscriptEvent(
      { type: 'speaker-correction', turnId: 'turn_2', words: [word('x', 'speaker_B', 0)] },
      { source: 'mic', offsetMs: 500 },
    );
    if (corr.type !== 'speaker-correction') throw new Error('type changed');
    expect(corr.turnId).toBe('mic:turn_2');
    expect(corr.words[0].speakerId).toBe('mic:speaker_B');
    expect(corr.words[0].startMs).toBe(500);

    const merge = tagTranscriptEvent(
      { type: 'speaker-merge', fromId: 'speaker_B', intoId: 'speaker_A' },
      OPTS,
    );
    expect(merge).toEqual({
      type: 'speaker-merge',
      fromId: 'tab:speaker_B',
      intoId: 'tab:speaker_A',
    });

    const relabel = tagTranscriptEvent(
      { type: 'speaker-relabel', fromId: 'speaker_A', toId: 'speaker_C' },
      OPTS,
    );
    expect(relabel).toEqual({
      type: 'speaker-relabel',
      fromId: 'tab:speaker_A',
      toId: 'tab:speaker_C',
    });
  });

  it('passes session/error envelope events through untouched', () => {
    const session: TranscriptEvent = { type: 'session', state: 'open', sessionId: 's1' };
    const error: TranscriptEvent = { type: 'error', error: new Error('x'), fatal: false };
    expect(tagTranscriptEvent(session, OPTS)).toBe(session);
    expect(tagTranscriptEvent(error, OPTS)).toBe(error);
  });
});

// ---- fakes for the media plumbing -------------------------------------------

interface FakeTrack {
  kind: 'audio' | 'video';
  stop: ReturnType<typeof vi.fn>;
  addEventListener: (name: string, fn: () => void) => void;
  fireEnded: () => void;
}

function fakeTrack(kind: 'audio' | 'video'): FakeTrack {
  const listeners: (() => void)[] = [];
  return {
    kind,
    stop: vi.fn(),
    addEventListener: (name, fn) => {
      if (name === 'ended') listeners.push(fn);
    },
    fireEnded: () => listeners.forEach((fn) => fn()),
  };
}

function fakeStream(tracks: FakeTrack[]) {
  let current = [...tracks];
  return {
    getTracks: () => [...current],
    getAudioTracks: () => current.filter((t) => t.kind === 'audio'),
    getVideoTracks: () => current.filter((t) => t.kind === 'video'),
    removeTrack: (t: FakeTrack) => {
      current = current.filter((x) => x !== t);
    },
  } as unknown as MediaStream & { getTracks(): FakeTrack[] };
}

function mockGetDisplayMedia(impl: () => Promise<unknown>) {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getDisplayMedia: vi.fn(impl) },
  });
}

describe('requestTabAudio', () => {
  afterEach(() => vi.restoreAllMocks());

  it('stops + removes the video track immediately and returns the audio-only stream', async () => {
    const video = fakeTrack('video');
    const audio = fakeTrack('audio');
    const stream = fakeStream([video, audio]);
    mockGetDisplayMedia(async () => stream);

    const result = await requestTabAudio();
    expect(video.stop).toHaveBeenCalledOnce();
    expect(audio.stop).not.toHaveBeenCalled();
    expect(result.getVideoTracks()).toHaveLength(0);
    expect(result.getAudioTracks()).toHaveLength(1);
    // echoCancellation must be OFF for the remote voices.
    expect(navigator.mediaDevices.getDisplayMedia).toHaveBeenCalledWith({
      audio: { echoCancellation: false },
      video: true,
    });
  });

  it('maps a denied/dismissed picker to TabCaptureDeniedError', async () => {
    const err = new DOMException('denied', 'NotAllowedError');
    mockGetDisplayMedia(async () => {
      throw err;
    });
    await expect(requestTabAudio()).rejects.toBeInstanceOf(TabCaptureDeniedError);
  });

  it('throws TabAudioUnavailableError (and stops everything) when no audio track', async () => {
    const video = fakeTrack('video');
    const stream = fakeStream([video]);
    mockGetDisplayMedia(async () => stream);
    await expect(requestTabAudio()).rejects.toBeInstanceOf(TabAudioUnavailableError);
    expect(video.stop).toHaveBeenCalled();
  });
});

// ---- startTabPipeline over faked AudioContext --------------------------------

class FakeWorkletNode {
  static last: FakeWorkletNode | null = null;
  port: { onmessage: ((ev: { data: { type: string; buffer: ArrayBuffer } }) => void) | null } = {
    onmessage: null,
  };
  disconnect = vi.fn();
  constructor() {
    FakeWorkletNode.last = this;
  }
}

class FakeAudioContext {
  static last: FakeAudioContext | null = null;
  sampleRate = 48000;
  audioWorklet = { addModule: vi.fn(async () => {}) };
  close = vi.fn(async () => {});
  private source = { connect: vi.fn(), disconnect: vi.fn() };
  createMediaStreamSource = vi.fn(() => this.source);
  get sourceNode() {
    return this.source;
  }
  constructor() {
    FakeAudioContext.last = this;
  }
}

describe('startTabPipeline', () => {
  beforeEach(() => {
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
    if (!URL.createObjectURL) {
      Object.assign(URL, { createObjectURL: () => 'blob:fake', revokeObjectURL: () => {} });
    }
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    FakeWorkletNode.last = null;
    FakeAudioContext.last = null;
  });

  it('delivers worklet frames to onFrame and releases everything on stop()', async () => {
    const audio = fakeTrack('audio');
    const stream = fakeStream([audio]);
    const frames: Int16Array[] = [];
    const handle = await startTabPipeline(stream, (f) => frames.push(f));

    const node = FakeWorkletNode.last!;
    const buffer = new Int16Array([1, 2, 3]).buffer;
    node.port.onmessage?.({ data: { type: 'frame', buffer } });
    expect(frames).toHaveLength(1);
    expect([...frames[0]]).toEqual([1, 2, 3]);

    await handle.stop();
    expect(audio.stop).toHaveBeenCalled();
    expect(FakeAudioContext.last!.close).toHaveBeenCalled();
    expect(node.port.onmessage).toBeNull();
  });

  it('stops the tab tracks and closes the context if worklet setup fails', async () => {
    const err = new Error('AudioWorklet unsupported');
    const audio = fakeTrack('audio');
    const stream = fakeStream([audio]);
    // Override the beforeEach stub: addModule rejects for this test only.
    vi.stubGlobal(
      'AudioContext',
      class extends FakeAudioContext {
        constructor() {
          super();
          this.audioWorklet = {
            addModule: vi.fn(async () => {
              throw err;
            }),
          };
        }
      },
    );

    await expect(startTabPipeline(stream, () => {})).rejects.toBe(err);
    expect(audio.stop).toHaveBeenCalled();
    expect(FakeAudioContext.last!.close).toHaveBeenCalled();
  });

  it("fires onEnded once when the user stops sharing (track 'ended'), tearing down", async () => {
    const audio = fakeTrack('audio');
    const stream = fakeStream([audio]);
    const onEnded = vi.fn();
    await startTabPipeline(stream, () => {}, { onEnded });

    audio.fireEnded();
    expect(onEnded).toHaveBeenCalledOnce();
    expect(audio.stop).toHaveBeenCalled();

    // Idempotent: a second 'ended' (or a stop() after teardown) is a no-op.
    audio.fireEnded();
    expect(onEnded).toHaveBeenCalledOnce();
  });
});
