import type { CopilotMessage, TranscriptSource } from '../../copilot/types';
import { useCopilot } from '../../copilot/useCopilot';
import Composer from './Composer';
import CopilotHeader from './CopilotHeader';
import MessageList from './MessageList';
import './copilot.css';

export interface CopilotSidebarProps {
  /** Injected transcript source (canned fixture in dev; liveSource in AIV-23). */
  transcriptSource: TranscriptSource;
  /** Restored history (AIV-24 persistence). */
  initialMessages?: CopilotMessage[];
  /** Emitted after every settled exchange (AIV-24 persistence). */
  onHistoryChange?: (messages: CopilotMessage[]) => void;
}

/**
 * Drop-in 388px copilot sidebar (AIV-21), matching
 * /.plans/designs/copilot-{active,empty}-{dark,light}.html.
 */
export default function CopilotSidebar({
  transcriptSource,
  initialMessages,
  onHistoryChange,
}: CopilotSidebarProps) {
  const copilot = useCopilot({ transcriptSource, initialMessages, onHistoryChange });

  return (
    <aside className="copilot" aria-label="Copilot chat">
      <CopilotHeader
        selectedModel={copilot.selectedModel}
        onSelectModel={copilot.setModel}
        onAutoPrompt={copilot.sendAutoPrompt}
        streaming={copilot.isStreaming}
      />
      <MessageList messages={copilot.messages} />
      <Composer onSend={copilot.sendFreeform} disabled={copilot.isStreaming} />
    </aside>
  );
}
