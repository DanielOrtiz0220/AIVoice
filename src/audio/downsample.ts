/**
 * Pure downsampling / conversion helpers shared by the AudioWorklet processor
 * and its unit tests. No DOM/AudioWorklet dependencies — keep it that way so
 * these stay unit-testable in Node.
 */

/**
 * Downsample a Float32 buffer from `fromRate` to `toRate` by linear
 * interpolation. Adequate for speech → 16 kHz STT (vendors apply their own
 * front-end filtering); not intended for hi-fi use.
 */
export function downsampleFloat32(
  input: Float32Array,
  fromRate: number,
  toRate: number,
): Float32Array {
  if (fromRate === toRate) return input.slice();
  if (fromRate < toRate) {
    throw new Error(`upsampling not supported (${fromRate} -> ${toRate})`);
  }
  const ratio = fromRate / toRate;
  const outLength = Math.floor(input.length / ratio);
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const frac = pos - i0;
    out[i] = input[i0] + (input[i1] - input[i0]) * frac;
  }
  return out;
}

/** Convert Float32 samples in [-1, 1] to Int16 PCM, clamping out-of-range. */
export function float32ToInt16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out;
}

export const TARGET_SAMPLE_RATE = 16_000;
/** 50 ms at 16 kHz. */
export const FRAME_SAMPLES = 800;
