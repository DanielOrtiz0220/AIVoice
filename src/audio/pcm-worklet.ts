/**
 * AudioWorklet processor source: downsamples the context rate (typically
 * 48 kHz) to 16 kHz Int16 PCM and posts 50 ms frames (800 samples) as
 * transferable ArrayBuffers.
 *
 * AudioWorklet modules load from a URL in a separate global scope, so the
 * processor is shipped as a source string turned into a Blob URL
 * (`pcmWorkletUrl()`), avoiding any bundler-specific worklet plumbing. The
 * DSP itself (linear-interpolation downsample + Int16 conversion) mirrors
 * src/audio/downsample.ts, which is the unit-tested reference
 * implementation.
 */
import { FRAME_SAMPLES, TARGET_SAMPLE_RATE } from './downsample';

export const PCM_WORKLET_NAME = 'aivoice-pcm-writer';

const processorSource = `
const TARGET_SAMPLE_RATE = ${TARGET_SAMPLE_RATE};
const FRAME_SAMPLES = ${FRAME_SAMPLES};

class PcmWriterProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Int16Array(FRAME_SAMPLES);
    this.frameFill = 0;
    // fractional read position carried across process() calls so the
    // downsample ratio stays exact across block boundaries
    this.readPos = 0;
    this.prevTail = 0; // last input sample of the previous block (for interpolation)
    this.hasPrevTail = false;
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel || channel.length === 0) return true;

    const ratio = sampleRate / TARGET_SAMPLE_RATE;
    let pos = this.readPos;

    while (pos < channel.length) {
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      const s0 = i0 === -1 ? this.prevTail : channel[i0];
      const s1 = channel[Math.min(i0 + 1, channel.length - 1)];
      const sample = s0 + (s1 - s0) * frac;

      const clamped = Math.max(-1, Math.min(1, sample));
      this.frame[this.frameFill++] =
        clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);

      if (this.frameFill === FRAME_SAMPLES) {
        const buffer = this.frame.buffer.slice(0);
        this.port.postMessage({ type: 'frame', buffer }, [buffer]);
        this.frameFill = 0;
      }
      pos += ratio;
    }

    this.readPos = pos - channel.length;
    this.prevTail = channel[channel.length - 1];
    this.hasPrevTail = true;
    return true;
  }
}

registerProcessor('${PCM_WORKLET_NAME}', PcmWriterProcessor);
`;

/** Blob URL for `audioContext.audioWorklet.addModule(...)`. */
export function pcmWorkletUrl(): string {
  const blob = new Blob([processorSource], { type: 'application/javascript' });
  return URL.createObjectURL(blob);
}
