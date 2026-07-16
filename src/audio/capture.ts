/**
 * Microphone capture: getUserMedia → AudioWorklet (48k → 16k Int16 PCM,
 * 50 ms/800-sample transferable frames) → onFrame callback.
 */
import { pcmWorkletUrl, PCM_WORKLET_NAME } from './pcm-worklet';

/** Typed permission error so the UI can distinguish "denied" from "broken". */
export class MicrophonePermissionError extends Error {
  readonly kind = 'microphone-permission-denied';
  constructor(cause?: unknown) {
    super('Microphone permission was denied');
    this.name = 'MicrophonePermissionError';
    this.cause = cause;
  }
}

export class NoMicrophoneError extends Error {
  readonly kind = 'no-microphone';
  constructor(cause?: unknown) {
    super('No microphone was found');
    this.name = 'NoMicrophoneError';
    this.cause = cause;
  }
}

export interface CaptureHandle {
  stop(): Promise<void>;
  readonly contextSampleRate: number;
}

export type FrameHandler = (frame: Int16Array) => void;

let active: CaptureHandle | null = null;

/**
 * Run a MediaStream through an AudioContext + the PCM worklet (context rate
 * → 16 kHz Int16, 50 ms/800-sample frames). Shared by the mic path below and
 * the tab path (src/capture/two-stream.ts). stop() tears down the whole
 * pipeline including the stream's tracks; it is idempotent.
 */
export async function startPcmPipeline(
  stream: MediaStream,
  onFrame: FrameHandler,
): Promise<CaptureHandle> {
  // The stream was already acquired by the caller (getUserMedia /
  // getDisplayMedia). If ANY of the pipeline setup below fails (no
  // AudioContext, worklet module unsupported, node wiring throws), release
  // the tracks and the context before rethrowing — otherwise the browser
  // keeps the mic/tab capture indicator on even though Start failed.
  let context: AudioContext | null = null;
  let source: MediaStreamAudioSourceNode;
  let node: AudioWorkletNode;
  try {
    context = new AudioContext();
    const workletUrl = pcmWorkletUrl();
    try {
      await context.audioWorklet.addModule(workletUrl);
    } finally {
      URL.revokeObjectURL(workletUrl);
    }

    source = context.createMediaStreamSource(stream);
    node = new AudioWorkletNode(context, PCM_WORKLET_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 1,
    });
    node.port.onmessage = (ev: MessageEvent<{ type: string; buffer: ArrayBuffer }>) => {
      if (ev.data?.type === 'frame') onFrame(new Int16Array(ev.data.buffer));
    };
    source.connect(node);
  } catch (e) {
    for (const track of stream.getTracks()) track.stop();
    if (context) await context.close().catch(() => {});
    throw e;
  }

  let stopped = false;
  return {
    contextSampleRate: context.sampleRate,
    async stop() {
      if (stopped) return;
      stopped = true;
      node.port.onmessage = null;
      source.disconnect();
      node.disconnect();
      for (const track of stream.getTracks()) track.stop();
      await context.close();
    },
  };
}

/**
 * Start microphone capture. Frames arrive as 800-sample (50 ms) Int16Array
 * chunks at 16 kHz. Throws MicrophonePermissionError / NoMicrophoneError.
 */
export async function startCapture(onFrame: FrameHandler): Promise<CaptureHandle> {
  if (active) throw new Error('capture already running — call stopCapture() first');

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    });
  } catch (e) {
    const name = (e as DOMException)?.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      throw new MicrophonePermissionError(e);
    }
    if (name === 'NotFoundError' || name === 'OverconstrainedError') {
      throw new NoMicrophoneError(e);
    }
    throw e;
  }

  const pipeline = await startPcmPipeline(stream, onFrame);
  const handle: CaptureHandle = {
    contextSampleRate: pipeline.contextSampleRate,
    async stop() {
      await pipeline.stop();
      if (active === handle) active = null;
    },
  };
  active = handle;
  return handle;
}

/** Stop the active capture, if any. */
export async function stopCapture(): Promise<void> {
  if (active) await active.stop();
}
