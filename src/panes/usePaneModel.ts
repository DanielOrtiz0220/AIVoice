/**
 * Pane model (AIV-19 Task 10) — pure selectors over the append-only
 * transcript store + the SpeakerLabelMap overlay, plus the `usePaneModel`
 * hook that subscribes both and recomputes on change.
 *
 * Rules (plan Task 10):
 *  - a pane exists iff the speaker has ≥1 FINALIZED word;
 *  - pane order = first-FINALIZED timestamp (newest last); a merge target
 *    keeps its own position;
 *  - per-pane lines are APPEND-ONLY: existing lines never reorder; a
 *    merged-away speaker's lines append at the merge TARGET's tail at the
 *    moment of the merge (see `mergeSeqs`), and later target lines append
 *    after those;
 *  - `speaker-correction` deltas re-attribute a turn's words to the
 *    corrected speaker (the line appends at that speaker's tail at the
 *    correction's seq — this is what makes PENDING→FINALIZED "move" a line
 *    strip→pane, creating the pane at that moment);
 *  - `text-correction` deltas (origin 'batch-repair', stretch) replace a
 *    line's text in place without moving it;
 *  - the tail strip is every word still awaiting attribution, in arrival
 *    order: PENDING turn-finals plus in-flight partials whose speaker has
 *    no pane yet. PENDING material NEVER renders inside a pane;
 *  - an in-flight partial whose (estimated) speaker already HAS a pane
 *    renders as that pane's trailing interim line (greyed + caret);
 *  - per-pane language meta ("EN · DE") derives from word language tags in
 *    first-appearance order (untagged words = EN).
 *
 * Merges/relabels live only in the label-map overlay (no store delta), so
 * they carry no seq. `createMergeSeqTracker` observes the label map and
 * records the store's latest seq when each merge lands — that is the
 * "placement seq" used to append merged-away lines at the target's tail.
 */
import { useEffect, useReducer, useRef } from 'react';
import type { TranscriptWord } from '../vendor/types';
import { chronologicalDeltas, speakerIdSource } from '../transcript/chronology';
import type { TranscriptDelta, TranscriptStore } from '../transcript/store';
import type { SpeakerLabelMap } from '../transcript/speakers';
import type { SpeakerPaneData } from './SpeakerPane';
import type { LineSegment, TranscriptLineData } from './TranscriptLine';

/** One word in the "attributing…" tail strip. */
export interface TailWord {
  id: string;
  text: string;
  /** Most recently arrived material renders slightly brighter (mockup `.w.fresh`). */
  fresh?: boolean;
}

export interface PaneModel {
  panes: SpeakerPaneData[];
  tail: TailWord[];
}

export const EMPTY_PANE_MODEL: PaneModel = { panes: [], tail: [] };

export interface PaneModelInput {
  deltas: readonly TranscriptDelta[];
  labels: SpeakerLabelMap;
  /** In-flight PENDING partial turns (turnId → words), arrival order. */
  partials?: ReadonlyMap<string, readonly TranscriptWord[]>;
  /** fromId → store seq at the moment the merge/relabel landed. */
  mergeSeqs?: ReadonlyMap<string, number>;
}

/** "0:04" / "12:31" — mm:ss offset from stream start (mono column). */
export function formatTimestamp(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

const BASE_LANGUAGE = 'en';

/** Group consecutive words into plain / code-switch (chip) segments. */
export function wordsToSegments(words: readonly TranscriptWord[]): LineSegment[] {
  const segments: LineSegment[] = [];
  for (const w of words) {
    const lang = (w.language ?? BASE_LANGUAGE).toLowerCase();
    const tag = lang === BASE_LANGUAGE ? undefined : lang.toUpperCase();
    const last = segments[segments.length - 1];
    if (last && last.langTag === tag) {
      last.text += ` ${w.text}`;
    } else {
      segments.push(tag ? { text: w.text, langTag: tag } : { text: w.text });
    }
  }
  return segments;
}

/** "EN · DE" — languages in first-appearance order over the given words. */
function languageMeta(words: readonly TranscriptWord[]): string | undefined {
  const seen: string[] = [];
  for (const w of words) {
    const lang = (w.language ?? BASE_LANGUAGE).toUpperCase();
    if (!seen.includes(lang)) seen.push(lang);
  }
  return seen.length > 0 ? seen.join(' · ') : undefined;
}

interface FoldedTurn {
  turnId: string;
  /**
   * Rank of the turn-final delta in the FOLD order (position in the
   * chronologically merged log — identical to seq order for single-source
   * sessions, wallclock order for two-stream sessions).
   */
  seq: number;
  /** Current attribution after folding corrections. */
  speakerId: string | null;
  pending: boolean;
  /** Rank of the delta that placed the turn at its CURRENT speaker. */
  placedSeq: number;
  words: readonly TranscriptWord[];
  /** text-correction override (origin 'batch-repair'). */
  textOverride?: string;
}

/** Fold the delta log into per-turn current state, in the given fold order. */
function foldTurns(deltas: readonly TranscriptDelta[]): FoldedTurn[] {
  const byTurn = new Map<string, FoldedTurn>();
  const order: FoldedTurn[] = [];
  deltas.forEach((d, rank) => {
    if (d.kind === 'turn-final') {
      const turn: FoldedTurn = {
        turnId: d.turnId,
        seq: rank,
        speakerId: d.speakerId,
        pending: d.attribution === 'PENDING',
        placedSeq: rank,
        words: d.words,
      };
      byTurn.set(d.turnId, turn);
      order.push(turn);
    } else if (d.kind === 'speaker-correction') {
      const turn = byTurn.get(d.turnId);
      if (turn) {
        // Re-attribution moves the whole turn to the corrected speaker; it
        // appends at that speaker's tail as of the correction's rank.
        turn.speakerId = d.speakerId;
        turn.pending = false;
        turn.placedSeq = rank;
      }
    } else if (d.kind === 'text-correction') {
      const turn = byTurn.get(d.turnId);
      // Batch repair replaces the text in place — position/speaker unchanged.
      if (turn) turn.textOverride = d.text;
    }
  });
  return order;
}

/** Follow the label-map merge chain (with cycle guard). */
function makeResolver(merges: readonly { from: string; into: string }[]) {
  return (speakerId: string): string => {
    let current = speakerId;
    const seen = new Set<string>([current]);
    for (;;) {
      const merge = merges.find((m) => m.from === current);
      if (!merge || seen.has(merge.into)) return current;
      current = merge.into;
      seen.add(current);
    }
  };
}

/** Build the full pane model. Pure: same inputs → same output. */
export function buildPaneModel(input: PaneModelInput): PaneModel {
  const { labels } = input;
  const partials = input.partials ?? new Map<string, readonly TranscriptWord[]>();
  const mergeSeqs = input.mergeSeqs ?? new Map<string, number>();
  const merges = labels.toJSON().merges;
  const resolve = makeResolver(merges);

  // Two-stream sessions (AIV-25 stretch): fold in merged CHRONOLOGICAL order
  // (wallclock-offset word timestamps) so mic/tab turns interleave by when
  // they were spoken, not by socket arrival. Single-source logs pass through
  // unchanged (identity — zero behavior change).
  const deltas = chronologicalDeltas(input.deltas);

  // mergeSeqs records store SEQ values; the fold works in RANK space (the
  // position within the — possibly reordered — fold order). Translate each
  // seq to its delta's rank (monotone for single-source logs, so all
  // placement comparisons are preserved exactly).
  const rankBySeq = new Map<number, number>();
  deltas.forEach((d, rank) => rankBySeq.set(d.seq, rank));

  const turns = foldTurns(deltas);

  // ---- group FINALIZED turns into panes (key = resolved speaker id) ----
  interface PaneGroup {
    resolvedId: string;
    firstFinalSeq: number; // min own placedSeq over members → pane order
    accentIndex: number;
    turns: { turn: FoldedTurn; effSeq: number }[];
  }
  const groups = new Map<string, PaneGroup>();
  // Accent slots are assigned per RAW speaker at its first FINALIZED turn and
  // never reassigned — panes keep their color even when other panes merge away.
  const accentByRaw = new Map<string, number>();
  let nextAccent = 1;

  const placedOrder = [...turns]
    .filter((t) => !t.pending && t.speakerId !== null)
    .sort((a, b) => a.placedSeq - b.placedSeq || a.seq - b.seq);

  for (const turn of placedOrder) {
    const raw = turn.speakerId!;
    if (!accentByRaw.has(raw)) accentByRaw.set(raw, nextAccent++);

    // A merged-away speaker's lines append at the TARGET's tail at the moment
    // of the merge: effective placement = max(own placement, each merge seq
    // crossed on the resolution chain) — merge seqs translated to fold ranks.
    let effSeq = turn.placedSeq;
    let current = raw;
    const seen = new Set<string>([current]);
    for (;;) {
      const merge = merges.find((m) => m.from === current);
      if (!merge || seen.has(merge.into)) break;
      const at = mergeSeqs.get(current);
      if (at !== undefined) effSeq = Math.max(effSeq, rankBySeq.get(at) ?? -1);
      current = merge.into;
      seen.add(current);
    }

    const resolvedId = resolve(raw);
    let group = groups.get(resolvedId);
    if (!group) {
      group = {
        resolvedId,
        firstFinalSeq: turn.placedSeq,
        accentIndex: accentByRaw.get(raw)!,
        turns: [],
      };
      groups.set(resolvedId, group);
    } else if (turn.placedSeq < group.firstFinalSeq) {
      group.firstFinalSeq = turn.placedSeq;
      group.accentIndex = accentByRaw.get(raw)!;
    }
    group.turns.push({ turn, effSeq });
  }

  // ---- tail strip: PENDING turn-finals, then unplaceable partials ----
  const tail: TailWord[] = [];
  const tailSources: { id: string; words: readonly TranscriptWord[] }[] = [];
  for (const turn of turns) {
    if (turn.pending) tailSources.push({ id: turn.turnId, words: turn.words });
  }

  // ---- in-flight partials: pane interim line when the speaker has a pane,
  //      tail strip otherwise (PENDING alone never creates a pane) ----
  const interimByPane = new Map<string, TranscriptLineData[]>();
  for (const [turnId, words] of partials) {
    const estimate = words.find((w) => w.speakerId !== null)?.speakerId ?? null;
    const resolvedId = estimate !== null ? resolve(estimate) : null;
    if (resolvedId !== null && groups.has(resolvedId)) {
      const lines = interimByPane.get(resolvedId) ?? [];
      lines.push({ id: `interim-${turnId}`, segments: wordsToSegments(words), interim: true });
      interimByPane.set(resolvedId, lines);
    } else {
      tailSources.push({ id: `partial-${turnId}`, words });
    }
  }

  for (let s = 0; s < tailSources.length; s++) {
    const source = tailSources[s];
    const fresh = s === tailSources.length - 1;
    source.words.forEach((w, i) => {
      tail.push({ id: `${source.id}-w${i}`, text: w.text, ...(fresh ? { fresh } : {}) });
    });
  }

  // ---- panes, ordered by first-FINALIZED (newest last) ----
  const panes: SpeakerPaneData[] = [...groups.values()]
    .sort((a, b) => a.firstFinalSeq - b.firstFinalSeq)
    .map((group) => {
      const ordered = [...group.turns].sort(
        (a, b) => a.effSeq - b.effSeq || a.turn.placedSeq - b.turn.placedSeq || a.turn.seq - b.turn.seq,
      );
      const lines: TranscriptLineData[] = ordered.map(({ turn }) => ({
        id: turn.turnId,
        timestamp: formatTimestamp(turn.words[0]?.startMs ?? 0),
        segments: turn.textOverride !== undefined
          ? [{ text: turn.textOverride }]
          : wordsToSegments(turn.words),
      }));
      lines.push(...(interimByPane.get(group.resolvedId) ?? []));
      const finalWords = ordered.flatMap(({ turn }) => turn.words);
      // Two-stream sessions prefix speaker ids per source (mic:/tab:) —
      // surface it so the pane header can badge Mic vs Tab. Single-stream
      // ids are unprefixed → no badge.
      const source = speakerIdSource(group.resolvedId) ?? undefined;
      return {
        speakerId: group.resolvedId,
        name: labels.labelFor(group.resolvedId),
        accentIndex: group.accentIndex,
        languages: languageMeta(finalWords),
        ...(source ? { source } : {}),
        lines,
      };
    });

  return { panes, tail };
}

/**
 * Records the store's latest seq at the moment each merge/relabel lands in
 * the label map — merges are overlay-only (no delta), so this is the only
 * way to know WHEN they happened relative to the append-only log.
 */
export interface MergeSeqTracker {
  mergeSeqs: ReadonlyMap<string, number>;
  dispose(): void;
}

export function createMergeSeqTracker(
  store: TranscriptStore,
  labels: SpeakerLabelMap,
): MergeSeqTracker {
  const mergeSeqs = new Map<string, number>();
  let seen = labels.toJSON().merges.length;
  const latestSeq = () => {
    const deltas = store.getDeltas();
    return deltas.length > 0 ? deltas[deltas.length - 1].seq : -1;
  };
  const unsubscribe = labels.subscribe(() => {
    const merges = labels.toJSON().merges;
    if (seen > merges.length) seen = merges.length; // an unmerge (toast Undo) removed one
    for (; seen < merges.length; seen++) {
      mergeSeqs.set(merges[seen].from, latestSeq());
    }
  });
  return { mergeSeqs, dispose: unsubscribe };
}

/**
 * React hook: subscribes to the store + label map (and an optional external
 * `version` bump for in-flight partials, which mutate in place) and returns
 * the current pane model.
 */
export function usePaneModel(opts: {
  store: TranscriptStore | null;
  labels: SpeakerLabelMap | null;
  partials?: ReadonlyMap<string, readonly TranscriptWord[]>;
  /** Bump when partials mutate in place (e.g. FixturePlayer onEvent). */
  version?: number;
}): PaneModel {
  const { store, labels, partials } = opts;
  const [, force] = useReducer((x: number) => x + 1, 0);
  const trackerRef = useRef<MergeSeqTracker | null>(null);

  useEffect(() => {
    if (!store || !labels) return;
    const tracker = createMergeSeqTracker(store, labels);
    trackerRef.current = tracker;
    const unsubStore = store.subscribe(() => force());
    const unsubLabels = labels.subscribe(() => force());
    force(); // catch appends between render and subscription
    return () => {
      unsubStore();
      unsubLabels();
      tracker.dispose();
      trackerRef.current = null;
    };
  }, [store, labels]);

  if (!store || !labels) return EMPTY_PANE_MODEL;
  return buildPaneModel({
    deltas: store.getDeltas(),
    labels,
    partials,
    mergeSeqs: trackerRef.current?.mergeSeqs,
  });
}
