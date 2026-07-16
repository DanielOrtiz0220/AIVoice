import { useEffect, useRef } from 'react';
import type { CopilotMessage } from '../../copilot/types';
import { deriveDividers } from '../../copilot/useCopilot';
import Message from './Message';
import ModelSwitchDivider from './ModelSwitchDivider';
import { ChatIcon, CheckIcon } from './icons';

function EmptyState() {
  return (
    <div className="cp-scroll cp-empty" data-testid="copilot-empty">
      <div className="empty-wrap">
        <div className="empty-glyph">
          <ChatIcon />
        </div>
        <h3 className="empty-title">Ask the copilot anything</h3>
        <p className="empty-sub">
          It reads the full rolling transcript from every speaker pane — so it always has the whole
          conversation in context.
        </p>
        <div className="empty-hint">
          <CheckIcon strokeWidth={2} />
          Grounded in the live transcript
        </div>
        <div className="empty-chips">
          <span className="chip">
            Tap <b>What are your thoughts?</b> to assess the latest proposal
          </span>
          <span className="chip">Or type a free-form question below</span>
        </div>
      </div>
    </div>
  );
}

export default function MessageList({ messages }: { messages: readonly CopilotMessage[] }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);

  // Bottom-pinned autoscroll: follow new content while the user is at the
  // bottom; stop following once they scroll up, resume when they return.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && pinnedRef.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  if (messages.length === 0) return <EmptyState />;

  const dividers = deriveDividers(messages);
  return (
    <div
      className="cp-scroll"
      ref={scrollRef}
      data-testid="copilot-messages"
      onScroll={() => {
        const el = scrollRef.current;
        if (el) pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
    >
      <div className="day-sep">Today</div>
      {messages.map((m) => (
        <MessageWithDivider key={m.id} message={m} dividerModel={dividers.get(m.id)} />
      ))}
    </div>
  );
}

function MessageWithDivider({
  message,
  dividerModel,
}: {
  message: CopilotMessage;
  dividerModel?: CopilotMessage['modelUsed'];
}) {
  return (
    <>
      {dividerModel && <ModelSwitchDivider model={dividerModel} />}
      <Message message={message} />
    </>
  );
}
