import { useRef, useState } from 'react';
import { CheckIcon, SendIcon } from './icons';

export interface ComposerProps {
  onSend: (question: string) => void;
  disabled: boolean;
}

/** Free-form composer: Enter sends, Shift+Enter inserts a newline. */
export default function Composer({ onSend, disabled }: ComposerProps) {
  const [value, setValue] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const send = () => {
    const trimmed = value.trim();
    if (!trimmed || disabled) return;
    onSend(trimmed);
    setValue('');
    textareaRef.current?.focus();
  };

  return (
    <div className="cp-composer">
      <div className="composer-box">
        <textarea
          ref={textareaRef}
          className="composer-input"
          placeholder="Ask anything about the conversation…"
          aria-label="Ask anything about the conversation"
          rows={1}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        <div className="composer-actions">
          <span className="hint">
            <CheckIcon strokeWidth={2} />
            Grounded in full transcript
          </span>
          <span className="kbd-mini">Enter to send</span>
          <button
            type="button"
            className={`send-btn${!value.trim() || disabled ? ' dim' : ''}`}
            aria-label="Send message"
            disabled={disabled || !value.trim()}
            onClick={send}
          >
            <SendIcon />
          </button>
        </div>
      </div>
    </div>
  );
}
