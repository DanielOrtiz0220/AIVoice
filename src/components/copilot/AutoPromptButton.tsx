import { BulbIcon } from './icons';

export interface AutoPromptButtonProps {
  onClick: () => void;
  /** Disabled while a response is streaming. */
  disabled: boolean;
}

/** "What are your thoughts?" one-click auto-prompt per the mockup. */
export default function AutoPromptButton({ onClick, disabled }: AutoPromptButtonProps) {
  return (
    <button type="button" className="think-btn" onClick={onClick} disabled={disabled}>
      <span className="ic">
        <BulbIcon />
      </span>
      <span className="tb-main">
        <span className="tb-title">What are your thoughts?</span>
        <span className="tb-sub">Assess the latest proposal on the table</span>
      </span>
      <span className="kbd">⌘⏎</span>
    </button>
  );
}
