/**
 * Canned-transcript TranscriptSource for AIV-20/21: serves the committed
 * fixtures/canned-transcript.json with auto-numbered "Speaker N" labels in
 * first-appearance order. This is the dev transcript source for the copilot
 * sidebar until liveSource (AIV-23) replaces it — same interface.
 *
 * This module is environment-agnostic (no Vite-specific imports) so
 * scripts/run-prompts.ts can reuse it under Node/tsx. The browser-only
 * `?raw` convenience wrapper lives in cannedSource.ts.
 */
import type { TranscriptEntry, TranscriptSource } from './types';

export interface CannedTranscriptFile {
  description: string;
  entries: TranscriptEntry[];
}

export function parseCannedTranscript(raw: string): CannedTranscriptFile {
  const parsed = JSON.parse(raw) as CannedTranscriptFile;
  if (!Array.isArray(parsed.entries)) {
    throw new Error('canned-transcript.json: missing entries array');
  }
  return parsed;
}

/**
 * Build a TranscriptSource over a fixed entry list, labelling speakers
 * "Speaker 1", "Speaker 2", … in first-appearance order.
 */
export function createFixtureSource(entries: readonly TranscriptEntry[]): TranscriptSource {
  const labelById = new Map<string, string>();
  for (const e of entries) {
    if (!labelById.has(e.speakerId)) {
      labelById.set(e.speakerId, `Speaker ${labelById.size + 1}`);
    }
  }
  return {
    entries: () => entries,
    labels: {
      labelFor: (speakerId) => labelById.get(speakerId) ?? 'Speaker ?',
    },
  };
}

