/**
 * The `.work` region (AIV-19 Task 8) — matches main-live-*.html /
 * main-empty-*.html / main-idle-*.html:
 *
 *   - SPEAKERS section header + live count (`.work-head`)
 *   - scrollable pane grid slot (`.panes-scroll > .panes`)
 *   - tail-strip slot under the grid (Task 10 renders TailStrip into it)
 *   - toast portal (`.toast-wrap`, fixed, bottom-center — Task 11 renders
 *     MergeToast into it)
 *   - empty states: 'idle' (no session yet) and 'listening' (recording but
 *     no speaker discovered yet)
 *
 * Purely presentational: props in, DOM out. Task 10 (pane model) supplies
 * `panes`/`countText` from the store + label map.
 */
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import SpeakerPane, { type SpeakerPaneData } from './SpeakerPane';
import type { PaneMenuTarget } from './PaneMenu';

export type EmptyStateKind = 'idle' | 'listening';

export interface PanesInteractions {
  /** Save a rename to the shared label map. */
  onRename: (speakerId: string, label: string) => void;
  /** Manual merge: `fromId` pane INTO `intoId` pane. */
  onMergeInto: (fromId: string, intoId: string) => void;
}

export interface PanesAreaProps {
  panes: SpeakerPaneData[];
  /** `.sec-count` text, e.g. "4 discovered · live" / "listening…" / "no session". */
  countText: string;
  /** Which empty state to show when `panes` is empty. */
  emptyState?: EmptyStateKind;
  /** Tail-strip slot — rendered under the grid (Task 10's TailStrip). */
  tailSlot?: ReactNode;
  /** Toast slot — portaled to a fixed bottom-center wrap (Task 11's MergeToast). */
  toastSlot?: ReactNode;
  /** Rename/merge handlers (Task 11); omitted → presentational panes. */
  interactions?: PanesInteractions;
  /** Speaker ids currently ghosting (merge collapse animation). */
  ghostingIds?: ReadonlySet<string>;
}

function MicOrb() {
  return (
    <div className="orb" aria-hidden="true">
      <svg
        width="34"
        height="34"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      >
        <path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
        <path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v4" />
      </svg>
    </div>
  );
}

function EmptyState({ kind }: { kind: EmptyStateKind }) {
  if (kind === 'idle') {
    return (
      <div className="empty" data-testid="empty-state-idle">
        <div className="empty-inner">
          <MicOrb />
          <h2>Ready to transcribe</h2>
          <p>
            Press <b>Start recording</b> to capture room audio.
          </p>
          <p>Live transcription with per-speaker panes across 18 languages.</p>
          <p className="hint">
            Audio streams to AssemblyAI over a short-lived token — no API key touches the browser.
          </p>
        </div>
      </div>
    );
  }
  return (
    <div className="empty" data-testid="empty-state-listening">
      <div className="empty-inner">
        <MicOrb />
        <h2>Listening for speakers…</h2>
        <p>Room audio is streaming to the transcription service.</p>
        <p>A pane will appear for each speaker as they're discovered.</p>
        <div className="listening" aria-hidden="true">
          <span className="bar" />
          <span className="bar" />
          <span className="bar" />
          <span className="bar" />
          <span className="bar" />
        </div>
        <p className="hint">
          Speaker labels are estimates that converge over time — panes can be renamed or merged as
          diarization settles.
        </p>
      </div>
    </div>
  );
}

export default function PanesArea({
  panes,
  countText,
  emptyState = 'idle',
  tailSlot,
  toastSlot,
  interactions,
  ghostingIds,
}: PanesAreaProps) {
  const menuTargetsFor = (speakerId: string): PaneMenuTarget[] =>
    panes
      .filter((p) => p.speakerId !== speakerId)
      .map((p) => ({ speakerId: p.speakerId, name: p.name, accentIndex: p.accentIndex }));
  return (
    <div className="work">
      <div className="work-head">
        <span className="sec-label">Speakers</span>
        <span className="sec-count">{countText}</span>
      </div>
      {panes.length === 0 ? (
        <EmptyState kind={emptyState} />
      ) : (
        <div className="panes-scroll">
          <div className="panes" data-testid="speaker-panes-grid">
            {panes.map((pane) => (
              <SpeakerPane
                key={pane.speakerId}
                pane={pane}
                ghosting={ghostingIds?.has(pane.speakerId) ?? false}
                interactions={
                  interactions
                    ? {
                        mergeTargets: menuTargetsFor(pane.speakerId),
                        onRename: interactions.onRename,
                        onMergeInto: interactions.onMergeInto,
                      }
                    : undefined
                }
              />
            ))}
          </div>
          {tailSlot}
        </div>
      )}
      {toastSlot != null &&
        createPortal(
          <div className="toast-wrap" role="status" aria-live="polite">
            {toastSlot}
          </div>,
          document.body,
        )}
    </div>
  );
}
