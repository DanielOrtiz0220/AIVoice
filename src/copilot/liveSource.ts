/**
 * Live transcript source for the copilot (AIV-23) — folds the SESSION's
 * append-only store + label overlay into the pinned TranscriptSource shape.
 *
 * `entries()` re-folds on every call (useCopilot re-serializes at each send),
 * so the prompt always carries the CURRENT state: corrections folded in,
 * renames/merges resolved via labelFor at serialize time. The fold IS
 * serializeForPrompt's (foldTranscriptLines, src/transcript/serialize.ts):
 * latest speaker- / text-correction per turn wins, line order stays the
 * original turn-final order (append-stable prefix → protects Anthropic
 * prompt caching).
 *
 * PENDING turns keep speakerId null → serialized as "Speaker ?" (the label
 * map maps null to UNKNOWN_SPEAKER_LABEL), never claiming a numbered label.
 */
import { foldTranscriptLines } from '../transcript/serialize';
import type { TranscriptStore } from '../transcript/store';
import type { SpeakerLabelMap } from '../transcript/speakers';
import type { TranscriptEntry, TranscriptSource } from './types';

export function createLiveSource(
  store: TranscriptStore,
  labels: SpeakerLabelMap,
): TranscriptSource {
  return {
    entries(): readonly TranscriptEntry[] {
      // TranscriptEntry.speakerId is a string; PENDING/unattributed lines use
      // '' which labelFor treats as unknown → the serializer prints the same
      // "Speaker ?" prefix serializeForPrompt uses.
      return foldTranscriptLines(store.getDeltas()).map((l) => ({
        speakerId: l.pending || l.speakerId === null ? '' : l.speakerId,
        text: l.text,
      }));
    },
    labels: {
      labelFor(speakerId: string): string {
        return labels.labelFor(speakerId === '' ? null : speakerId);
      },
    },
  };
}
