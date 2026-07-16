// @vitest-environment jsdom
/**
 * startPcmPipeline setup-failure cleanup: once the caller has acquired a
 * MediaStream, any failure while wiring the AudioContext/worklet pipeline
 * must stop the stream's tracks and close the context before rethrowing
 * (review finding: unsupported-worklet failure left the mic/tab capture
 * indicator on even though Start failed).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { startPcmPipeline } from './capture';

function fakeTrack(kind: 'audio' | 'video') {
  return { kind, stop: vi.fn(), addEventListener: vi.fn() };
}

function fakeStream(tracks: ReturnType<typeof fakeTrack>[]) {
  return {
    getTracks: () => [...tracks],
    getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
  } as unknown as MediaStream;
}

class FakeWorkletNode {
  port: { onmessage: unknown } = { onmessage: null };
  disconnect = vi.fn();
}

class FakeAudioContext {
  static last: FakeAudioContext | null = null;
  static addModuleImpl: () => Promise<void> = async () => {};
  sampleRate = 48000;
  audioWorklet = { addModule: vi.fn(() => FakeAudioContext.addModuleImpl()) };
  close = vi.fn(async () => {});
  createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
  constructor() {
    FakeAudioContext.last = this;
  }
}

describe('startPcmPipeline setup failure', () => {
  beforeEach(() => {
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
    if (!URL.createObjectURL) {
      Object.assign(URL, { createObjectURL: () => 'blob:fake', revokeObjectURL: () => {} });
    }
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    FakeAudioContext.last = null;
    FakeAudioContext.addModuleImpl = async () => {};
  });

  it('stops the tracks and closes the context when addModule rejects', async () => {
    const err = new Error('AudioWorklet unsupported');
    FakeAudioContext.addModuleImpl = async () => {
      throw err;
    };
    const audio = fakeTrack('audio');
    const stream = fakeStream([audio]);

    await expect(startPcmPipeline(stream, () => {})).rejects.toBe(err);
    expect(audio.stop).toHaveBeenCalled();
    expect(FakeAudioContext.last!.close).toHaveBeenCalled();
  });

  it('stops the tracks and closes the context when node wiring throws', async () => {
    const err = new Error('worklet node construction failed');
    vi.stubGlobal(
      'AudioWorkletNode',
      class {
        constructor() {
          throw err;
        }
      },
    );
    const audio = fakeTrack('audio');
    const stream = fakeStream([audio]);

    await expect(startPcmPipeline(stream, () => {})).rejects.toBe(err);
    expect(audio.stop).toHaveBeenCalled();
    expect(FakeAudioContext.last!.close).toHaveBeenCalled();
  });

  it('succeeds and leaves tracks alive when setup does not throw', async () => {
    const audio = fakeTrack('audio');
    const stream = fakeStream([audio]);

    const handle = await startPcmPipeline(stream, () => {});
    expect(audio.stop).not.toHaveBeenCalled();
    expect(FakeAudioContext.last!.close).not.toHaveBeenCalled();

    await handle.stop();
    expect(audio.stop).toHaveBeenCalled();
    expect(FakeAudioContext.last!.close).toHaveBeenCalled();
  });
});
