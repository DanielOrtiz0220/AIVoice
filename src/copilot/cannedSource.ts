/**
 * Browser-side convenience: the committed canned fixture as a ready-to-use
 * TranscriptSource, imported via Vite `?raw` so the bytes are identical to
 * fixtures/canned-transcript.json. Node scripts use fixtureSource.ts + fs
 * instead (this module is Vite-only).
 */
import cannedRaw from '../../fixtures/canned-transcript.json?raw';
import { createFixtureSource, parseCannedTranscript } from './fixtureSource';
import type { TranscriptSource } from './types';

export { cannedRaw };

/** The committed canned fixture as a ready-to-use source. */
export function cannedFixtureSource(): TranscriptSource {
  return createFixtureSource(parseCannedTranscript(cannedRaw).entries);
}
