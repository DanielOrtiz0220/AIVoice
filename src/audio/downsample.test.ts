import { describe, it, expect } from 'vitest';
import {
  downsampleFloat32,
  float32ToInt16,
  FRAME_SAMPLES,
  TARGET_SAMPLE_RATE,
} from './downsample';

function sine(freq: number, sampleRate: number, seconds: number, amplitude = 0.5): Float32Array {
  const out = new Float32Array(Math.round(sampleRate * seconds));
  for (let i = 0; i < out.length; i++) {
    out[i] = amplitude * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  }
  return out;
}

describe('downsampleFloat32', () => {
  it('48k → 16k yields exactly 1/3 the samples', () => {
    const input = sine(440, 48_000, 1);
    const out = downsampleFloat32(input, 48_000, TARGET_SAMPLE_RATE);
    expect(out.length).toBe(Math.floor(input.length / 3));
  });

  it('44.1k → 16k yields floor(length / ratio) samples', () => {
    const input = sine(440, 44_100, 0.5);
    const out = downsampleFloat32(input, 44_100, TARGET_SAMPLE_RATE);
    expect(out.length).toBe(Math.floor(input.length / (44_100 / 16_000)));
  });

  it('same-rate input is returned unchanged (as a copy)', () => {
    const input = sine(440, 16_000, 0.1);
    const out = downsampleFloat32(input, 16_000, 16_000);
    expect(out).not.toBe(input);
    expect(Array.from(out)).toEqual(Array.from(input));
  });

  it('preserves the waveform: downsampled sine stays a sine of the same frequency', () => {
    // Compare against a directly generated 16 kHz sine; tolerance covers
    // linear interpolation error at speech-band frequencies.
    const seconds = 0.25;
    const out = downsampleFloat32(sine(440, 48_000, seconds), 48_000, 16_000);
    const reference = sine(440, 16_000, seconds);
    for (let i = 0; i < out.length; i++) {
      expect(Math.abs(out[i] - reference[i])).toBeLessThan(0.02);
    }
  });

  it('rejects upsampling', () => {
    expect(() => downsampleFloat32(new Float32Array(10), 16_000, 48_000)).toThrow(
      /upsampling/,
    );
  });
});

describe('float32ToInt16', () => {
  it('maps full-scale values to Int16 extremes and clamps beyond them', () => {
    const out = float32ToInt16(new Float32Array([1, -1, 2.5, -2.5, 0]));
    expect(Array.from(out)).toEqual([32767, -32768, 32767, -32768, 0]);
  });

  it('scales mid-range values proportionally', () => {
    const out = float32ToInt16(new Float32Array([0.5, -0.5]));
    expect(out[0]).toBe(Math.round(0.5 * 0x7fff));
    expect(out[1]).toBe(Math.round(-0.5 * 0x8000));
  });

  it('a clipped sine never exceeds Int16 range', () => {
    const loud = sine(440, 16_000, 0.1, 1.4); // deliberately clipping
    const out = float32ToInt16(loud);
    for (const s of out) {
      expect(s).toBeGreaterThanOrEqual(-32768);
      expect(s).toBeLessThanOrEqual(32767);
    }
    // and it actually hits the rails
    expect(Math.max(...out)).toBe(32767);
    expect(Math.min(...out)).toBe(-32768);
  });
});

describe('frame constants', () => {
  it('FRAME_SAMPLES is 50 ms at the 16 kHz target rate', () => {
    expect(FRAME_SAMPLES).toBe((TARGET_SAMPLE_RATE * 50) / 1000);
    expect(FRAME_SAMPLES).toBe(800);
  });
});
