import { describe, it, expect } from 'vitest';
import { createSessionBuffer, encodeWav } from './session-buffer';

function ascii(view: DataView, offset: number, length: number): string {
  let s = '';
  for (let i = 0; i < length; i++) s += String.fromCharCode(view.getUint8(offset + i));
  return s;
}

// jsdom's Blob has no arrayBuffer(); read via FileReader instead.
async function blobBytes(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

describe('encodeWav', () => {
  it('writes the canonical 44-byte RIFF/WAVE header for 16 kHz mono s16le', () => {
    const pcm = new Int16Array([0, 100, -100, 32767, -32768]);
    const buf = encodeWav(pcm, 16000);
    const view = new DataView(buf);

    expect(buf.byteLength).toBe(44 + 10); // header + 5 samples * 2 bytes
    expect(ascii(view, 0, 4)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(36 + 10); // file size - 8
    expect(ascii(view, 8, 4)).toBe('WAVE');
    expect(ascii(view, 12, 4)).toBe('fmt ');
    expect(view.getUint32(16, true)).toBe(16); // PCM fmt chunk size
    expect(view.getUint16(20, true)).toBe(1); // PCM format
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16000); // sample rate
    expect(view.getUint32(28, true)).toBe(32000); // byte rate = rate * blockAlign
    expect(view.getUint16(32, true)).toBe(2); // block align
    expect(view.getUint16(34, true)).toBe(16); // bits per sample
    expect(ascii(view, 36, 4)).toBe('data');
    expect(view.getUint32(40, true)).toBe(10); // data byte length
  });

  it('round-trips the PCM samples verbatim (little-endian)', () => {
    const pcm = new Int16Array([1, -2, 3, -32768, 32767, 0]);
    const buf = encodeWav(pcm);
    expect(Array.from(new Int16Array(buf, 44))).toEqual(Array.from(pcm));
  });
});

describe('createSessionBuffer', () => {
  it('accumulates frames and reports samples/duration', () => {
    const buffer = createSessionBuffer();
    buffer.append(new Int16Array(800)); // one 50 ms frame at 16 kHz
    buffer.append(new Int16Array(800));
    expect(buffer.sampleCount()).toBe(1600);
    expect(buffer.durationMs()).toBe(100);
  });

  it('copies appended frames (caller may reuse the underlying buffer)', async () => {
    const buffer = createSessionBuffer();
    const frame = new Int16Array([1, 2, 3]);
    buffer.append(frame);
    frame[0] = 99; // mutate after append — the buffered copy must not change
    const bytes = await blobBytes(buffer.toWavBlob());
    expect(Array.from(new Int16Array(bytes, 44))).toEqual([1, 2, 3]);
  });

  it('toWavBlob concatenates all frames in order with audio/wav type', async () => {
    const buffer = createSessionBuffer();
    buffer.append(new Int16Array([1, 2]));
    buffer.append(new Int16Array([3]));
    buffer.append(new Int16Array([4, 5, 6]));
    const blob = buffer.toWavBlob();
    expect(blob.type).toBe('audio/wav');
    const bytes = await blobBytes(blob);
    expect(Array.from(new Int16Array(bytes, 44))).toEqual([1, 2, 3, 4, 5, 6]);
    expect(new DataView(bytes).getUint32(40, true)).toBe(12);
  });

  it('clear() empties the buffer', async () => {
    const buffer = createSessionBuffer();
    buffer.append(new Int16Array(800));
    buffer.clear();
    expect(buffer.sampleCount()).toBe(0);
    expect(buffer.durationMs()).toBe(0);
    const bytes = await blobBytes(buffer.toWavBlob());
    expect(bytes.byteLength).toBe(44); // header only
  });
});
