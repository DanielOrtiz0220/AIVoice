/**
 * ONE merge pipeline for vendor + manual merges (AIV-19 Task 11).
 *
 * Both paths converge on `requestMerge(fromId, intoId, { manual })`:
 *   1. capture the CURRENT display labels (toast text uses labels at merge
 *      time, incl. any renames);
 *   2. ghost the source pane (`.pane.ghost` — fades/scales via CSS) for
 *      ~500 ms; `prefers-reduced-motion` → skip straight to 3;
 *   3. land `labels.merge(fromId, intoId)` in the overlay (the pane model
 *      collapses the source pane into the target) and show the toast —
 *      auto-dismiss ~5 s, Undo on MANUAL merges only.
 *
 * Undo = label-map revert (`labels.unmerge`): the merged-away pane
 * reappears with its own label; the transcript store is untouched
 * (merges never were deltas).
 *
 * Vendor merges route here via FixturePlayer's `applyMerge` option (and
 * later the AIV-23 session wiring); manual merges via the pane menu.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SpeakerLabelMap } from '../transcript/speakers';
import type { MergeToastData } from './MergeToast';

export const MERGE_GHOST_MS = 500;

export interface MergePipeline {
  /** Speaker ids whose panes are currently ghosting (collapse animation). */
  ghostingIds: ReadonlySet<string>;
  /** Active toasts, oldest first. */
  toasts: readonly MergeToastData[];
  requestMerge(fromId: string, intoId: string, opts: { manual: boolean }): void;
  undo(toast: MergeToastData): void;
  dismiss(toast: MergeToastData): void;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function useMergePipeline(labels: SpeakerLabelMap | null): MergePipeline {
  const [ghostingIds, setGhostingIds] = useState<ReadonlySet<string>>(new Set());
  const [toasts, setToasts] = useState<readonly MergeToastData[]>([]);
  const nextId = useRef(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  useEffect(
    () => () => {
      for (const t of timers.current) clearTimeout(t);
      timers.current.clear();
    },
    [],
  );

  const requestMerge = useCallback(
    (fromId: string, intoId: string, opts: { manual: boolean }) => {
      if (!labels || fromId === intoId) return;
      // Labels are captured NOW — the toast reads current labels at merge time.
      const toast: MergeToastData = {
        id: nextId.current++,
        fromId,
        intoId,
        fromLabel: labels.labelFor(fromId),
        intoLabel: labels.labelFor(intoId),
        manual: opts.manual,
      };
      const land = () => {
        labels.merge(fromId, intoId);
        setGhostingIds((prev) => {
          if (!prev.has(fromId)) return prev;
          const next = new Set(prev);
          next.delete(fromId);
          return next;
        });
        setToasts((prev) => [...prev, toast]);
      };
      if (prefersReducedMotion()) {
        land(); // reduced motion → instant, no ghost phase
        return;
      }
      setGhostingIds((prev) => new Set(prev).add(fromId));
      const timer = setTimeout(() => {
        timers.current.delete(timer);
        land();
      }, MERGE_GHOST_MS);
      timers.current.add(timer);
    },
    [labels],
  );

  const dismiss = useCallback((toast: MergeToastData) => {
    setToasts((prev) => prev.filter((t) => t.id !== toast.id));
  }, []);

  const undo = useCallback(
    (toast: MergeToastData) => {
      labels?.unmerge(toast.fromId, toast.intoId);
      dismiss(toast);
    },
    [labels, dismiss],
  );

  return { ghostingIds, toasts, requestMerge, undo, dismiss };
}
