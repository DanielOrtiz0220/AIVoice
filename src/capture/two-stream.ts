/**
 * Two-stream capture (AIV-25 stretch, plan Task 24 — Chrome-only).
 *
 * "Capture remote call" adds a SECOND audio path next to the mic: tab audio
 * via getDisplayMedia (Chrome exposes tab audio when the user picks a tab and
 * checks "Also share tab audio"). Each stream gets its own worklet pipeline
 * and its OWN AssemblyAIAdapter instance — temp tokens are SINGLE-USE, so two
 * sockets mean two mints (SessionProvider passes mintAssemblyAIToken to each
 * connect()).
 *
 * This module owns:
 *  - the PURE per-stream event tagging (`tagTranscriptEvent`): speakerIds and
 *    turnIds are prefixed `mic:`/`tab:` so the two vendors' label spaces
 *    (both emit speaker_A, turn_0, …) never collide in the shared store /
 *    label map, and word timestamps are wallclock-offset onto the SESSION
 *    timeline (each socket's startMs is relative to ITS OWN connection start
 *    — the provider records a per-stream epoch at connect and passes
 *    `offsetMs = epoch - session.startedAt`);
 *  - tab-audio acquisition (`requestTabAudio`, typed errors for the denied /
 *    no-audio-track paths) and the tab worklet pipeline (`startTabPipeline`,
 *    same 48k→16k Int16 50 ms frames as src/audio/capture.ts) with an
 *    `onEnded` hook for the user stopping the share mid-session.
 *
 * The mic path is untouched: the session buffer tees MIC frames only, so the
 * batch repair pass keeps targeting the mic stream.
 */
import type { TranscriptEvent, TranscriptWord } from '../vendor/types';
import type { CaptureHandle, FrameHandler } from '../audio/capture';
import { pcmWorkletUrl, PCM_WORKLET_NAME } from '../audio/pcm-worklet';

import { prefixSpeakerId, speakerIdSource, type DeltaSource } from '../transcript/chronology';

export type StreamSource = DeltaSource;

// Prefix helpers live with the fold (src/transcript/chronology.ts) so pure
// consumers (pane model, exports) never import the capture module.
export { prefixSpeakerId, speakerIdSource };

// ---- pure per-stream event tagging ------------------------------------------

export interface TagOptions {
  source: StreamSource;
  /**
   * Wallclock offset of this stream's t=0 relative to the SESSION timeline
   * (per-stream connect epoch − session startedAt), applied to every word's
   * startMs/endMs so the shared fold can merge the two streams by time.
   */
  offsetMs: number;
}

function tagWord(w: TranscriptWord, opts: TagOptions): TranscriptWord {
  return {
    ...w,
    speakerId: w.speakerId === null ? null : prefixSpeakerId(opts.source, w.speakerId),
    startMs: w.startMs + opts.offsetMs,
    endMs: w.endMs + opts.offsetMs,
  };
}

/**
 * Tag one vendor event for the shared session: prefix turnIds/speakerIds
 * with the stream source and shift word times onto the session timeline.
 * `session`/`error` envelope events pass through untouched (the provider
 * routes them per-stream before tagging matters).
 */
export function tagTranscriptEvent(e: TranscriptEvent, opts: TagOptions): TranscriptEvent {
  switch (e.type) {
    case 'partial':
      return {
        ...e,
        turnId: `${opts.source}:${e.turnId}`,
        words: e.words.map((w) => tagWord(w, opts)),
      };
    case 'final':
      return {
        ...e,
        turnId: `${opts.source}:${e.turnId}`,
        words: e.words.map((w) => tagWord(w, opts)),
      };
    case 'speaker-correction':
      return {
        ...e,
        turnId: `${opts.source}:${e.turnId}`,
        words: e.words.map((w) => tagWord(w, opts)),
      };
    case 'speaker-merge':
      return {
        ...e,
        fromId: prefixSpeakerId(opts.source, e.fromId),
        intoId: prefixSpeakerId(opts.source, e.intoId),
      };
    case 'speaker-relabel':
      return {
        ...e,
        fromId: prefixSpeakerId(opts.source, e.fromId),
        toId: prefixSpeakerId(opts.source, e.toId),
      };
    case 'session':
    case 'error':
      return e;
  }
}

// ---- tab audio acquisition (Chrome getDisplayMedia) -------------------------

/** User dismissed/denied the tab picker → session proceeds mic-only. */
export class TabCaptureDeniedError extends Error {
  readonly kind = 'tab-capture-denied';
  constructor(cause?: unknown) {
    super('Tab capture was denied');
    this.name = 'TabCaptureDeniedError';
    this.cause = cause;
  }
}

/** Picker succeeded but the chosen surface has no audio track (user did not
 *  check "Also share tab audio", or picked a window/screen without audio). */
export class TabAudioUnavailableError extends Error {
  readonly kind = 'tab-audio-unavailable';
  constructor() {
    super('The shared tab has no audio track');
    this.name = 'TabAudioUnavailableError';
  }
}

/**
 * Show Chrome's share picker and return a MediaStream holding ONLY the tab's
 * audio track (echoCancellation off — remote voices must not be cancelled
 * against the local mic). Chrome requires video:true to offer tab sharing;
 * the video track is stopped immediately, we never render it.
 *
 * Call this FIRST inside the Start gesture (before any long awaits) so the
 * picker keeps its transient user activation.
 */
export async function requestTabAudio(): Promise<MediaStream> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      audio: { echoCancellation: false },
      video: true,
    });
  } catch (e) {
    const name = (e as DOMException)?.name;
    if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'AbortError') {
      throw new TabCaptureDeniedError(e);
    }
    throw e;
  }
  // Audio-only from here on: drop the mandatory video track right away.
  for (const track of stream.getVideoTracks()) {
    track.stop();
    stream.removeTrack(track);
  }
  const audio = stream.getAudioTracks();
  if (audio.length === 0) {
    for (const track of stream.getTracks()) track.stop();
    throw new TabAudioUnavailableError();
  }
  return stream;
}

// ---- tab worklet pipeline ----------------------------------------------------

export interface TabPipelineOptions {
  /** The user stopped sharing (audio track 'ended') — mic continues. */
  onEnded?: () => void;
}

/**
 * Run the tab audio stream through its own AudioContext + PCM worklet
 * (48k→16k Int16, 50 ms/800-sample frames — identical to the mic pipeline in
 * src/audio/capture.ts). Frames go to `onFrame` → the TAB adapter only; the
 * session buffer never sees them (repair stays mic-only).
 */
export async function startTabPipeline(
  stream: MediaStream,
  onFrame: FrameHandler,
  options: TabPipelineOptions = {},
): Promise<CaptureHandle> {
  const context = new AudioContext();
  const workletUrl = pcmWorkletUrl();
  try {
    await context.audioWorklet.addModule(workletUrl);
  } finally {
    URL.revokeObjectURL(workletUrl);
  }

  const source = context.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(context, PCM_WORKLET_NAME, {
    numberOfInputs: 1,
    numberOfOutputs: 0,
    channelCount: 1,
  });
  node.port.onmessage = (ev: MessageEvent<{ type: string; buffer: ArrayBuffer }>) => {
    if (ev.data?.type === 'frame') onFrame(new Int16Array(ev.data.buffer));
  };
  source.connect(node);

  let stopped = false;
  const handle: CaptureHandle = {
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

  // Chrome fires 'ended' on the audio track when the user hits "Stop sharing".
  const audioTrack = stream.getAudioTracks()[0];
  if (audioTrack) {
    audioTrack.addEventListener('ended', () => {
      if (stopped) return;
      void handle.stop();
      options.onEnded?.();
    });
  }

  return handle;
}
