import type { ClaudeModel } from '../../api/client';
import AutoPromptButton from './AutoPromptButton';
import ModelDropdown from './ModelDropdown';
import { SparkIcon } from './icons';

export interface CopilotHeaderProps {
  selectedModel: ClaudeModel;
  onSelectModel: (model: ClaudeModel) => void;
  onAutoPrompt: () => void;
  streaming: boolean;
}

export default function CopilotHeader({
  selectedModel,
  onSelectModel,
  onAutoPrompt,
  streaming,
}: CopilotHeaderProps) {
  return (
    <div className="cp-header">
      <div className="cp-title-row">
        <span className="cp-spark">
          <SparkIcon />
        </span>
        <span className="cp-title">
          Copilot
          <span className="sub">Grounded in live transcript</span>
        </span>
        <ModelDropdown selectedModel={selectedModel} onSelect={onSelectModel} />
      </div>
      <AutoPromptButton onClick={onAutoPrompt} disabled={streaming} />
    </div>
  );
}
