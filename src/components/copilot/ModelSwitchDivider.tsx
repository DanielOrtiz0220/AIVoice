import type { ClaudeModel } from '../../api/client';
import { SwitchIcon } from './icons';

/** Inline "Model switched to <model>" divider per the mockup. */
export default function ModelSwitchDivider({ model }: { model: ClaudeModel }) {
  return (
    <div className="switch-note" role="note">
      <SwitchIcon />
      Model switched to <b>{model}</b>
    </div>
  );
}
