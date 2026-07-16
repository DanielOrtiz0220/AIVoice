import { useEffect, useRef, useState } from 'react';
import type { ClaudeModel } from '../../api/client';
import { CheckIcon, ChevronIcon } from './icons';

export const MODEL_OPTIONS: Array<{ id: ClaudeModel; description: string }> = [
  { id: 'claude-opus-4-8', description: 'Deepest reasoning · default' },
  { id: 'claude-sonnet-5', description: 'Faster · lower latency' },
];

export interface ModelDropdownProps {
  selectedModel: ClaudeModel;
  onSelect: (model: ClaudeModel) => void;
}

/** Model picker per the mockup: pill button + listbox menu. */
export default function ModelDropdown({ selectedModel, onSelect }: ModelDropdownProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div className="model-select" ref={rootRef}>
      <button
        type="button"
        className="model-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="mdot" />
        {selectedModel}
        <ChevronIcon />
      </button>
      {open && (
        <div className="model-menu" role="listbox" aria-label="Model">
          {MODEL_OPTIONS.map((opt) => {
            const selected = opt.id === selectedModel;
            return (
              <button
                type="button"
                key={opt.id}
                className={`model-opt${selected ? ' sel' : ''}`}
                role="option"
                aria-selected={selected}
                onClick={() => {
                  onSelect(opt.id);
                  setOpen(false);
                }}
              >
                <span className="mo-main">
                  <span className="mo-name">{opt.id}</span>
                  <span className="mo-desc">{opt.description}</span>
                </span>
                <span className="check">
                  <CheckIcon />
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
