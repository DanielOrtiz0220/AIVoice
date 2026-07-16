/**
 * Serializes copilot transcript entries into the prompt's transcript block:
 * one line per entry, "Speaker 2: …", using the labels CURRENT at call time
 * (renames/merges show up on the next send). Pure and deterministic: the
 * same (entries, labels) input always yields byte-identical output, and
 * appending entries with unchanged labels only appends lines (append-stable
 * prefix — protects Anthropic prompt caching upstream of this block).
 */
import type { CopilotLabels, TranscriptEntry } from './types';

export function serializeTranscript(
  entries: readonly TranscriptEntry[],
  labels: CopilotLabels,
): string {
  return entries.map((e) => `${labels.labelFor(e.speakerId)}: ${e.text}`).join('\n');
}
