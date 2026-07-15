/**
 * PURE live↔batch transcript diff (AIV-25 batch repair, plan Task 22).
 *
 * Compares the live session transcript (append-only store deltas) against a
 * batch re-transcription (ElevenLabs Scribe v2, diarize=true) and computes
 * the corrective deltas to append:
 *   - `speaker-correction` where the batch attribution disagrees with live
 *   - `text-correction` (origin 'batch-repair') where the text differs
 *     materially (whitespace/punctuation/case-insensitive comparison)
 *
 * No I/O, no store access, inputs never mutated. When the transcripts agree
 * the result is an empty array.
 *
 * Pipeline: normalize both → align live↔batch words by timestamp overlap
 * (sequence-alignment fallback for clock drift) → majority-vote map
 * batch speaker id → live speakerId → per-turn comparisons.
 */
import type { TranscriptDelta } from '../transcript/store';

// ---- Vendor response shape (verified live 2026-07-15) -----------------------
// POST https://api.elevenlabs.io/v1/speech-to-text
//   multipart: file, model_id=scribe_v2, diarize=true, timestamps_granularity=word
// → { language_code, language_probability, text, words[], transcription_id,
//     audio_duration_secs }
//   words[]: { text, start, end (SECONDS), type: 'word'|'spacing'|'audio_event',
//              speaker_id: 'speaker_0'|…, logprob }

export interface ScribeWord {
  text: string;
  start: number; // seconds
  end: number; // seconds
  type: 'word' | 'spacing' | 'audio_event';
  speaker_id?: string | null;
  logprob?: number;
}

export interface ScribeResponse {
  language_code?: string;
  language_probability?: number;
  text: string;
  words: ScribeWord[];
  transcription_id?: string;
  audio_duration_secs?: number;
}

/** Normalized batch word: ms offsets, spacing/audio events dropped. */
export interface BatchWord {
  text: string;
  startMs: number;
  endMs: number;
  speaker: string; // vendor speaker id, e.g. "speaker_0"
}

/** Flatten a Scribe response to word tokens with ms timestamps. */
export function normalizeBatchResponse(response: ScribeResponse): BatchWord[] {
  return (response.words ?? [])
    .filter((w) => w.type === 'word' && w.text.trim().length > 0)
    .map((w) => ({
      text: w.text,
      startMs: Math.round(w.start * 1000),
      endMs: Math.round(w.end * 1000),
      speaker: w.speaker_id ?? 'unknown',
    }));
}

// ---- Live transcript folding -------------------------------------------------

interface LiveTurn {
  turnId: string;
  speakerId: string | null; // effective (latest speaker-correction folded)
  text: string; // effective (latest text-correction folded)
  words: { text: string; startMs: number; endMs: number }[];
}

/** Fold store deltas into effective per-turn state (latest correction wins). */
function foldLiveTurns(deltas: readonly TranscriptDelta[]): LiveTurn[] {
  const turns: LiveTurn[] = [];
  const byId = new Map<string, LiveTurn>();
  for (const d of deltas) {
    if (d.kind === 'turn-final') {
      const turn: LiveTurn = {
        turnId: d.turnId,
        speakerId: d.speakerId,
        text: d.text,
        words: d.words.map((w) => ({ text: w.text, startMs: w.startMs, endMs: w.endMs })),
      };
      turns.push(turn);
      byId.set(d.turnId, turn);
    } else if (d.kind === 'speaker-correction') {
      const turn = byId.get(d.turnId);
      if (turn) turn.speakerId = d.speakerId;
    } else if (d.kind === 'text-correction') {
      const turn = byId.get(d.turnId);
      if (turn) turn.text = d.text;
    }
  }
  return turns;
}

// ---- Normalized text comparison ----------------------------------------------

/** Lower-case, strip punctuation, collapse whitespace → token string. */
export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, '')
    .split(/\s+/u)
    .filter((t) => t.length > 0)
    .join(' ');
}

function normalizeToken(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

// ---- Word alignment -----------------------------------------------------------

interface FlatLiveWord {
  turnIndex: number;
  text: string;
  startMs: number;
  endMs: number;
}

/**
 * Align each live word to the batch word with the greatest timestamp overlap.
 * Live words with no temporal overlap (clock drift, missing timings) fall
 * back to sequence alignment: an order-preserving match on normalized token
 * text, anchored between the nearest timestamp-matched neighbours.
 * Returns liveIndex → batchIndex (or -1 when unmatched).
 */
function alignWords(liveWords: FlatLiveWord[], batchWords: readonly BatchWord[]): number[] {
  const match = new Array<number>(liveWords.length).fill(-1);
  if (batchWords.length === 0) return match;

  // Pass 1: timestamp overlap. Batch words are time-ordered; sweep a cursor.
  let cursor = 0;
  for (let i = 0; i < liveWords.length; i++) {
    const lw = liveWords[i];
    // Rewind conservatively (turns can slightly overlap), then scan forward.
    while (cursor > 0 && batchWords[cursor].endMs > lw.startMs) cursor--;
    let best = -1;
    let bestOverlap = 0;
    for (let j = cursor; j < batchWords.length; j++) {
      const bw = batchWords[j];
      if (bw.startMs >= lw.endMs) break;
      const overlap = Math.min(lw.endMs, bw.endMs) - Math.max(lw.startMs, bw.startMs);
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        best = j;
      }
    }
    if (best >= 0) {
      match[i] = best;
      cursor = best;
    }
  }

  // Pass 2: sequence-alignment fallback for unmatched words (drift): find an
  // equal normalized token in the batch window between the neighbouring
  // matched indices, preserving order.
  for (let i = 0; i < liveWords.length; i++) {
    if (match[i] !== -1) continue;
    const token = normalizeToken(liveWords[i].text);
    if (!token) continue;
    // Window: after the previous matched batch index, before the next one.
    let lo = 0;
    for (let k = i - 1; k >= 0; k--) {
      if (match[k] !== -1) {
        lo = match[k] + 1;
        break;
      }
    }
    let hi = batchWords.length;
    for (let k = i + 1; k < liveWords.length; k++) {
      if (match[k] !== -1) {
        hi = match[k];
        break;
      }
    }
    for (let j = lo; j < hi; j++) {
      if (normalizeToken(batchWords[j].text) === token) {
        match[i] = j;
        break;
      }
    }
  }

  return match;
}

// ---- Diff ----------------------------------------------------------------------

/** The corrective deltas diff emits (store assigns seq/at on append). */
export type RepairDelta =
  | { kind: 'speaker-correction'; turnId: string; speakerId: string }
  | { kind: 'text-correction'; turnId: string; text: string; origin: 'batch-repair' };

/**
 * Compute corrective deltas from the live store deltas + normalized batch
 * words. Pure; empty array when the transcripts agree.
 */
export function computeRepairDeltas(
  liveDeltas: readonly TranscriptDelta[],
  batchWords: readonly BatchWord[],
): RepairDelta[] {
  const turns = foldLiveTurns(liveDeltas);
  const liveWords: FlatLiveWord[] = [];
  turns.forEach((turn, turnIndex) => {
    for (const w of turn.words) {
      liveWords.push({ turnIndex, text: w.text, startMs: w.startMs, endMs: w.endMs });
    }
  });

  const match = alignWords(liveWords, batchWords);

  // Majority vote: batch speaker id → live speakerId, over all aligned word
  // pairs where the live word's turn has an attributed speaker.
  const votes = new Map<string, Map<string, number>>(); // batch → live → count
  for (let i = 0; i < liveWords.length; i++) {
    const j = match[i];
    if (j === -1) continue;
    const liveSpeaker = turns[liveWords[i].turnIndex].speakerId;
    if (liveSpeaker === null) continue;
    const batchSpeaker = batchWords[j].speaker;
    const inner = votes.get(batchSpeaker) ?? new Map<string, number>();
    inner.set(liveSpeaker, (inner.get(liveSpeaker) ?? 0) + 1);
    votes.set(batchSpeaker, inner);
  }
  const speakerMap = new Map<string, string>(); // batch → live
  for (const [batchSpeaker, inner] of votes) {
    let bestLive: string | null = null;
    let bestCount = 0;
    for (const [liveSpeaker, count] of inner) {
      if (count > bestCount) {
        bestCount = count;
        bestLive = liveSpeaker;
      }
    }
    if (bestLive !== null) speakerMap.set(batchSpeaker, bestLive);
  }

  const out: RepairDelta[] = [];
  for (let t = 0; t < turns.length; t++) {
    const turn = turns[t];
    // Aligned batch indices for this turn.
    const batchIdx: number[] = [];
    for (let i = 0; i < liveWords.length; i++) {
      if (liveWords[i].turnIndex === t && match[i] !== -1) batchIdx.push(match[i]);
    }
    if (batchIdx.length === 0) continue; // no batch evidence — leave the turn alone

    // Speaker: majority batch speaker among this turn's aligned words, mapped
    // to the live speaker id space. Batch speakers with no live counterpart
    // become `batch:<id>` (a genuinely new speaker discovered by the repair).
    const speakerCounts = new Map<string, number>();
    for (const j of batchIdx) {
      speakerCounts.set(batchWords[j].speaker, (speakerCounts.get(batchWords[j].speaker) ?? 0) + 1);
    }
    let turnBatchSpeaker: string | null = null;
    let best = 0;
    for (const [speaker, count] of speakerCounts) {
      if (count > best) {
        best = count;
        turnBatchSpeaker = speaker;
      }
    }
    if (turnBatchSpeaker !== null) {
      const mapped = speakerMap.get(turnBatchSpeaker) ?? `batch:${turnBatchSpeaker}`;
      if (mapped !== turn.speakerId) {
        out.push({ kind: 'speaker-correction', turnId: turn.turnId, speakerId: mapped });
      }
    }

    // Text: batch words spanning this turn's aligned range, compared
    // punctuation/whitespace/case-insensitively.
    const lo = Math.min(...batchIdx);
    const hi = Math.max(...batchIdx);
    const batchText = batchWords
      .slice(lo, hi + 1)
      .map((w) => w.text)
      .join(' ');
    if (normalizeText(batchText) !== normalizeText(turn.text)) {
      out.push({
        kind: 'text-correction',
        turnId: turn.turnId,
        text: batchText,
        origin: 'batch-repair',
      });
    }
  }
  return out;
}
