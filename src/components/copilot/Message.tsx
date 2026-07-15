import type { CopilotMessage } from '../../copilot/types';
import { CheckIcon } from './icons';

/** Badge text per the mockup: "opus-4-8" / "sonnet-5" (claude- prefix dropped). */
export function shortModel(model: string): string {
  return model.replace(/^claude-/, '');
}

function formatTime(atMs: number): string {
  const d = new Date(atMs);
  const h = d.getHours().toString();
  const m = d.getMinutes().toString().padStart(2, '0');
  return `${h}:${m}`;
}

export default function Message({ message }: { message: CopilotMessage }) {
  if (message.role === 'user') {
    return (
      <div className="msg user">
        <div className="msg-meta">
          <span className="msg-role">You</span>
          <span className="msg-time">{formatTime(message.atMs)}</span>
        </div>
        <div className="bubble-user">{message.text}</div>
      </div>
    );
  }

  return (
    <div className={`msg assistant${message.streaming ? ' streaming' : ''}`}>
      <div className="msg-meta">
        <span className="msg-role">Copilot</span>
        {message.isAutoPrompt && <span className="badge-auto">◆ Auto-prompt</span>}
        <span className="badge-model">
          <span className="mdot" />
          {shortModel(message.modelUsed)}
        </span>
        {message.streaming ? (
          <span className="typing-meta">
            streaming
            <span className="typing-dots">
              <i />
              <i />
              <i />
            </span>
          </span>
        ) : (
          <span className="msg-time">{formatTime(message.atMs)}</span>
        )}
      </div>
      <div className="bubble-ai">
        <span className="ai-text">
          {message.text}
          {message.streaming && <span className="cursor" data-testid="streaming-cursor" />}
        </span>
        {message.error && (
          <p className="ai-error" role="alert">
            Request failed: {message.error}. You can send again.
          </p>
        )}
        {!message.streaming && !message.error && message.text && (
          // Grounded affordance: label only — never fabricated references.
          <span className="grounded">
            <CheckIcon strokeWidth={2} />
            Grounded in transcript · <span className="src">full conversation</span>
          </span>
        )}
      </div>
    </div>
  );
}
