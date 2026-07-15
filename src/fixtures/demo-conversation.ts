/**
 * Committed synthetic demo conversation (AIV-19 Task 9).
 *
 * A timed script of pinned `TranscriptEvent`s (src/vendor/types.ts) that the
 * FixturePlayer (./replay.ts) dispatches into the transcript store + speaker
 * label map. Sample text is reused from the design mockups
 * (/code/.plans/designs/main-live-*.html).
 *
 * The script deliberately exercises every AIV-19 behavior:
 *  - ≥3 speakers appearing staggered (A → B → C → E)
 *  - multilingual code-switching lines (DE, ES→EN, FR→EN) with per-word
 *    `language` tags
 *  - a PENDING→FINALIZED resolution: turn t4 arrives with no speaker
 *    estimate (attribution PENDING) and is later FINALIZED to speaker C by a
 *    `speaker-correction` — C's pane must only appear at that moment
 *  - PENDING words for a NEVER-seen speaker (turn t9, `aai-GHOST`): proves
 *    no pane appears on PENDING alone
 *  - one mid-conversation `speaker-merge` (aai-E → aai-A)
 *  - one `speaker-relabel` (vendor retires aai-B in favor of aai-B2; the
 *    pane identity survives)
 *  - a trailing partial (interim caret material) that never finalizes
 */
import type { TranscriptEvent, TranscriptWord } from '../vendor/types';

export interface FixtureEntry {
  /** Dispatch offset from playback start, ms. Strictly non-decreasing. */
  atMs: number;
  event: TranscriptEvent;
}

/** Vendor speaker ids used by the script. */
export const DEMO_SPEAKERS = {
  A: 'aai-A', // Speaker 1
  B: 'aai-B', // Speaker 2 (retired via relabel → B2)
  B2: 'aai-B2', // Speaker 2 after the vendor relabel
  C: 'aai-C', // Speaker 3 (appears via PENDING→FINALIZED resolution)
  E: 'aai-E', // Speaker 4, merged into A mid-conversation
  GHOST: 'aai-GHOST', // only ever PENDING — must never get a pane
} as const;

type WordPart = string | { text: string; language: string };

/** Build a word list from text parts with evenly spaced offsets. */
function words(
  speakerId: string | null,
  attribution: TranscriptWord['attribution'],
  startMs: number,
  parts: WordPart[],
): TranscriptWord[] {
  const out: TranscriptWord[] = [];
  let cursor = startMs;
  for (const part of parts) {
    const text = typeof part === 'string' ? part : part.text;
    const language = typeof part === 'string' ? undefined : part.language;
    for (const w of text.split(/\s+/).filter(Boolean)) {
      out.push({
        text: w,
        speakerId,
        attribution,
        startMs: cursor,
        endMs: cursor + 260,
        confidence: 0.94,
        ...(language ? { language } : {}),
      });
      cursor += 300;
    }
  }
  return out;
}

function textOf(ws: TranscriptWord[]): string {
  return ws.map((w) => w.text).join(' ');
}

const { A, B, B2, C, E, GHOST } = DEMO_SPEAKERS;

// ---- turn word lists (mockup sample text) ----

const t1Words = words(A, 'FINALIZED', 0, [
  "Okay, let's align on the rollout plan before we bring in the vendor.",
]);

const t2Words = words(B, 'FINALIZED', 2_000, [
  'Agreed on the token server. My only worry is the pending-word latency during code-switching.',
]);

// Code-switch: EN → DE → EN (Speaker 1's mockup line).
const t3Words = words(A, 'FINALIZED', 4_000, [
  'I think we should ship the token server first —',
  { text: 'das ist wirklich der kritische Teil,', language: 'de' },
  'everything else depends on it.',
]);

// Arrives with NO speaker estimate (attribution PENDING, speakerId null),
// later FINALIZED to C by a speaker-correction. Code-switch ES → EN.
const t4WordsPending = words(null, 'PENDING', 5_200, [
  { text: 'Perfecto, yo puedo tomar el spike, pero', language: 'es' },
  'the timeline is tight if we also do the batch repair pass.',
]);
const t4WordsFinal = t4WordsPending.map((w) => ({
  ...w,
  speakerId: C,
  attribution: 'FINALIZED' as const,
}));

// Speaker E (later merged into A). Code-switch FR → EN.
const t5Words = words(E, 'FINALIZED', 6_600, [
  { text: "Je suis d'accord, mais", language: 'fr' },
  'we should keep the cost tracking visible in the UI.',
]);

const t6Words = words(B, 'FINALIZED', 8_200, [
  "AssemblyAI holds the PENDING label until it's confident — we just need to render that gracefully.",
]);

// After the vendor relabel B → B2: same person, retired id.
const t7Words = words(B2, 'FINALIZED', 9_400, [
  'Can we get a spike on the merge UX by Thursday?',
]);

const t8Words = words(C, 'FINALIZED', 10_200, [
  "Let's descope the second pass for the PoC.",
]);

// NEVER-seen speaker: PENDING estimate only, never finalized → no pane.
const t9WordsPending = words(GHOST, 'PENDING', 10_900, [
  '…and the socket duration billing means we should',
]);

// Trailing interim partial for A (caret material), never finalized.
const t10WordsPartial = words(A, 'PENDING', 11_600, [
  'So my proposal is: freeze the schema this week',
]);

/** The demo script, ordered by `atMs`. */
export const demoConversation: readonly FixtureEntry[] = [
  { atMs: 0, event: { type: 'session', state: 'connecting' } },
  { atMs: 200, event: { type: 'session', state: 'open', sessionId: 'fixture-demo' } },

  // Speaker A appears.
  { atMs: 600, event: { type: 'partial', turnId: 't1', words: t1Words.slice(0, 5).map((w) => ({ ...w, attribution: 'PENDING' as const })) } },
  { atMs: 1_400, event: { type: 'final', turnId: 't1', words: t1Words, text: textOf(t1Words) } },

  // Speaker B appears (staggered).
  { atMs: 2_400, event: { type: 'partial', turnId: 't2', words: t2Words.slice(0, 6).map((w) => ({ ...w, attribution: 'PENDING' as const })) } },
  { atMs: 3_400, event: { type: 'final', turnId: 't2', words: t2Words, text: textOf(t2Words) } },

  // A again, with a German code-switch.
  { atMs: 4_400, event: { type: 'final', turnId: 't3', words: t3Words, text: textOf(t3Words) } },

  // t4 arrives with NO speaker estimate → PENDING (tail strip, no pane) …
  { atMs: 5_400, event: { type: 'final', turnId: 't4', words: t4WordsPending, text: textOf(t4WordsPending) } },
  // … and resolves to C: PENDING→FINALIZED (C's pane appears NOW).
  { atMs: 6_400, event: { type: 'speaker-correction', turnId: 't4', words: t4WordsFinal } },

  // Speaker E appears with a French code-switch …
  { atMs: 7_000, event: { type: 'final', turnId: 't5', words: t5Words, text: textOf(t5Words) } },
  // … and the vendor collapses E into A mid-conversation.
  { atMs: 8_000, event: { type: 'speaker-merge', fromId: E, intoId: A } },

  { atMs: 8_600, event: { type: 'final', turnId: 't6', words: t6Words, text: textOf(t6Words) } },

  // Vendor retires B's id in favor of B2 (pane identity survives) …
  { atMs: 9_000, event: { type: 'speaker-relabel', fromId: B, toId: B2 } },
  // … and B's next turn arrives under the new id.
  { atMs: 9_600, event: { type: 'final', turnId: 't7', words: t7Words, text: textOf(t7Words) } },

  { atMs: 10_400, event: { type: 'final', turnId: 't8', words: t8Words, text: textOf(t8Words) } },

  // PENDING words for a never-seen speaker — must never create a pane.
  { atMs: 11_000, event: { type: 'partial', turnId: 't9', words: t9WordsPending } },

  // Trailing interim partial (caret) that never finalizes.
  { atMs: 11_800, event: { type: 'partial', turnId: 't10', words: t10WordsPartial } },
];
