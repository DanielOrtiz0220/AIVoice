/**
 * Per-pane kebab menu (AIV-19 Task 11) — matches `.menu` in
 * main-interactions-*.html:
 *
 *   MERGE INTO…            (group label)
 *   <other open panes, by their CURRENT labels, with accent swatches>
 *   ─────────
 *   Rename speaker
 *
 * No "Dismiss pane" (reconciled decision: out of scope).
 *
 * A11y: role="menu" / role="menuitem", roving focus (ArrowUp/Down, Home/End),
 * Enter/Space activates, Esc closes; the opener (kebab) restores focus —
 * see SpeakerPane.
 */
import { useEffect, useRef } from 'react';
import { speakerAccentVar } from './SpeakerPane';

export interface PaneMenuTarget {
  speakerId: string;
  name: string;
  accentIndex: number;
}

export interface PaneMenuProps {
  /** Label of the pane this menu belongs to (for the aria label). */
  paneName: string;
  /** The OTHER open panes, by their current labels. */
  mergeTargets: PaneMenuTarget[];
  onMergeInto: (targetSpeakerId: string) => void;
  onRename: () => void;
  /** Close without action (Esc / outside click). Focus restore is the caller's job. */
  onClose: () => void;
}

export default function PaneMenu({
  paneName,
  mergeTargets,
  onMergeInto,
  onRename,
  onClose,
}: PaneMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);

  // Focus the first item on open; close on outside pointerdown.
  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const items = menu.querySelectorAll<HTMLElement>('[role="menuitem"]');
    items[0]?.focus();
    const onPointerDown = (e: PointerEvent) => {
      if (!menu.contains(e.target as Node)) onClose();
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [onClose]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const menu = menuRef.current;
    if (!menu) return;
    const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const current = items.indexOf(document.activeElement as HTMLElement);
    const focusAt = (i: number) => items[(i + items.length) % items.length]?.focus();
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        focusAt(current + 1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        focusAt(current - 1);
        break;
      case 'Home':
        e.preventDefault();
        focusAt(0);
        break;
      case 'End':
        e.preventDefault();
        focusAt(items.length - 1);
        break;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        onClose();
        break;
      case 'Tab':
        onClose();
        break;
      default:
        break;
    }
  };

  const activate = (fn: () => void) => (e: React.KeyboardEvent | React.MouseEvent) => {
    if ('key' in e && e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    fn();
  };

  return (
    <div
      className="menu"
      role="menu"
      aria-label={`${paneName} options`}
      ref={menuRef}
      onKeyDown={onKeyDown}
    >
      {mergeTargets.length > 0 && (
        <>
          <div className="mgroup">Merge into…</div>
          {mergeTargets.map((target) => (
            <div
              key={target.speakerId}
              className="mitem"
              role="menuitem"
              tabIndex={-1}
              onClick={activate(() => onMergeInto(target.speakerId))}
              onKeyDown={activate(() => onMergeInto(target.speakerId))}
            >
              <span
                className="sw"
                style={{ background: speakerAccentVar(target.accentIndex) }}
                aria-hidden="true"
              />
              {target.name}
            </div>
          ))}
          <div className="msep" aria-hidden="true" />
        </>
      )}
      <div
        className="mitem"
        role="menuitem"
        tabIndex={-1}
        onClick={activate(onRename)}
        onKeyDown={activate(onRename)}
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
        </svg>
        Rename speaker
      </div>
    </div>
  );
}
