/**
 * One speaker pane card (AIV-19 Tasks 8/10/11) — matches `.pane` in
 * main-live-*.html / main-interactions-*.html: header (color swatch, name,
 * rename hint, language meta, kebab) + scrollable auto-following body.
 *
 * Interactions (Task 11, optional — presentational without them):
 *  - click the name (or menu "Rename speaker") → inline input; Enter/blur
 *    saves, Esc cancels, empty value reverts; writes to the SHARED label map
 *    via `onRename`;
 *  - kebab opens the PaneMenu ("MERGE INTO…" other panes + rename), with
 *    focus returned to the kebab on close;
 *  - `ghosting` renders the `.pane.ghost` collapse state during a merge.
 */
import { useEffect, useRef, useState } from 'react';
import TranscriptLine, { type TranscriptLineData } from './TranscriptLine';
import { useAutoFollow } from './useAutoFollow';
import PaneMenu, { type PaneMenuTarget } from './PaneMenu';

export interface SpeakerPaneData {
  speakerId: string;
  /** Current display label from the SpeakerLabelMap overlay. */
  name: string;
  /** 1-based accent slot → --spk-N token (wraps after 4, like the mockups). */
  accentIndex: number;
  /** Language meta for the header, e.g. "EN · DE". */
  languages?: string;
  /**
   * Capture source badge (AIV-25 two-stream): 'mic' | 'tab' when the session
   * ran with "Capture remote call" (speaker ids prefixed per source);
   * undefined for single-stream sessions → no badge.
   */
  source?: 'mic' | 'tab';
  lines: TranscriptLineData[];
}

export interface SpeakerPaneInteractions {
  /** The OTHER open panes (current labels) for the "MERGE INTO…" menu group. */
  mergeTargets: PaneMenuTarget[];
  /** Save a rename to the shared label map. */
  onRename: (speakerId: string, label: string) => void;
  /** Manual merge: this pane INTO the target. */
  onMergeInto: (fromId: string, intoId: string) => void;
}

/** The mockups define 4 speaker accents; further speakers wrap around. */
const ACCENT_COUNT = 4;

export function speakerAccentVar(accentIndex: number): string {
  const slot = ((accentIndex - 1) % ACCENT_COUNT) + 1;
  return `var(--spk-${slot})`;
}

export default function SpeakerPane({
  pane,
  interactions,
  ghosting = false,
}: {
  pane: SpeakerPaneData;
  interactions?: SpeakerPaneInteractions;
  /** Merge collapse animation state (`.pane.ghost`). */
  ghosting?: boolean;
}) {
  const swatch = speakerAccentVar(pane.accentIndex);
  // Auto-follow: pinned to the bottom while following; recompute whenever
  // the rendered content changes (line count + last line's text).
  const lastLine = pane.lines[pane.lines.length - 1];
  const contentKey = `${pane.lines.length}:${lastLine ? lastLine.segments.map((s) => s.text).join(' ') : ''}`;
  const follow = useAutoFollow<HTMLDivElement>(contentKey);

  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(pane.name);
  const kebabRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (renaming) inputRef.current?.select();
  }, [renaming]);

  const startRename = () => {
    if (!interactions) return;
    setDraft(pane.name);
    setRenaming(true);
  };

  const saveRename = () => {
    const value = draft.trim();
    // Empty value reverts to the previous label.
    if (value.length > 0 && value !== pane.name) {
      interactions?.onRename(pane.speakerId, value);
    }
    setRenaming(false);
  };

  const cancelRename = () => {
    setDraft(pane.name);
    setRenaming(false);
  };

  const closeMenu = (restoreFocus = true) => {
    setMenuOpen(false);
    if (restoreFocus) kebabRef.current?.focus();
  };

  return (
    <div
      className={ghosting ? 'pane ghost' : 'pane'}
      data-speaker-id={pane.speakerId}
      aria-hidden={ghosting || undefined}
    >
      <div className="pane-head">
        <span className="spk-swatch" style={{ background: swatch }} aria-hidden="true" />
        {renaming ? (
          <span className="rename">
            <input
              ref={inputRef}
              aria-label="Rename speaker"
              value={draft}
              autoFocus
              onChange={(e) => setDraft(e.target.value)}
              onBlur={saveRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  saveRename();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  cancelRename();
                }
              }}
            />
            <span className="save" aria-hidden="true">
              ↵ save
            </span>
          </span>
        ) : interactions ? (
          <button
            type="button"
            className="spk-name spk-name-btn"
            aria-label={`Rename ${pane.name}`}
            onClick={startRename}
          >
            {pane.name}
          </button>
        ) : (
          <span className="spk-name">{pane.name}</span>
        )}
        {!renaming && <span className="spk-edit-hint">click to rename</span>}
        {pane.source && (
          <span className={`src-badge ${pane.source}`} data-testid="source-badge">
            {pane.source === 'tab' ? 'Tab' : 'Mic'}
          </span>
        )}
        <span className="spacer" style={{ flex: 1 }} />
        {pane.languages && <span className="spk-meta">{pane.languages}</span>}
        <button
          ref={kebabRef}
          className="kebab"
          type="button"
          aria-label={`${pane.name} options`}
          aria-haspopup="menu"
          aria-expanded={menuOpen || undefined}
          onClick={() => (interactions ? setMenuOpen((open) => !open) : undefined)}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <circle cx="12" cy="5" r="1.6" />
            <circle cx="12" cy="12" r="1.6" />
            <circle cx="12" cy="19" r="1.6" />
          </svg>
        </button>
      </div>
      {menuOpen && interactions && (
        <PaneMenu
          paneName={pane.name}
          mergeTargets={interactions.mergeTargets}
          onMergeInto={(targetId) => {
            closeMenu(false);
            interactions.onMergeInto(pane.speakerId, targetId);
          }}
          onRename={() => {
            closeMenu(false);
            startRename();
          }}
          onClose={() => closeMenu()}
        />
      )}
      <div
        className="pane-body"
        role="log"
        aria-label={`${pane.name} transcript`}
        ref={follow.ref}
        onScroll={follow.onScroll}
      >
        {pane.lines.map((line) => (
          <TranscriptLine key={line.id} line={line} />
        ))}
      </div>
      {follow.following && (
        <span className="auto-follow" aria-hidden="true">
          ↓ following
        </span>
      )}
    </div>
  );
}
