/**
 * Session audio buffer (AIV-25 batch repair, plan Task 22).
 *
 * Tees the 16 kHz Int16 50 ms capture frames (see src/audio/capture.ts) into
 * memory so the full session audio can be re-transcribed by the ElevenLabs
 * Scribe v2 BATCH endpoint after stop. ~1.9 MB/min — fine for a PoC.
 *
 * Ownership / integration point (Task 19 — SessionProvider):
 *   const buffer = createSessionBuffer();      // on Start (fresh per session)
 *   onFrame: (f) => { buffer.append(f); adapter.sendAudio(f); }
 *   // on Stop, if buffer.durationMs() >= MIN_REPAIR_AUDIO_MS:
 *   runBatchRepair({ wavBlob: buffer.toWavBlob(), store })  // src/repair/batch-repair.ts
 *   buffer.clear();                            // on Restart
 *
 * The buffer COPIES each frame: capture frames arrive as transferable
 * ArrayBuffers that callers may reuse.
 */

export const SESSION_SAMPLE_RATE = 16000;

export interface SessionBuffer {
  /** Append one capture frame (any length; copied). */
  append(frame: Int16Array): void;
  /** Total buffered samples. */
  sampleCount(): number;
  /** Buffered audio duration in ms. */
  durationMs(): number;
  /** Drop all buffered audio (Restart / after a successful repair). */
  clear(): void;
  /** Encode everything buffered so far as a mono 16-bit PCM WAV blob. */
  toWavBlob(): Blob;
}

export function createSessionBuffer(sampleRate: number = SESSION_SAMPLE_RATE): SessionBuffer {
  let chunks: Int16Array[] = [];
  let samples = 0;

  return {
    append(frame) {
      chunks.push(frame.slice()); // copy — the caller may reuse the buffer
      samples += frame.length;
    },
    sampleCount() {
      return samples;
    },
    durationMs() {
      return (samples / sampleRate) * 1000;
    },
    clear() {
      chunks = [];
      samples = 0;
    },
    toWavBlob() {
      const pcm = new Int16Array(samples);
      let offset = 0;
      for (const chunk of chunks) {
        pcm.set(chunk, offset);
        offset += chunk.length;
      }
      return new Blob([encodeWav(pcm, sampleRate)], { type: 'audio/wav' });
    },
  };
}

/**
 * Encode mono 16-bit PCM into a WAV container: the canonical 44-byte RIFF
 * header followed by the little-endian samples. Pure — exported for tests.
 */
export function encodeWav(pcm: Int16Array, sampleRate: number = SESSION_SAMPLE_RATE): ArrayBuffer {
  const dataBytes = pcm.length * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };

  const numChannels = 1;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true); // file size - 8
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size (PCM)
  view.setUint16(20, 1, true); // audio format 1 = PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true); // byte rate
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  // Sample data, little-endian.
  const out = new Int16Array(buffer, 44);
  out.set(pcm);
  return buffer;
}
