/**
 * Entry for /copilot-dev.html — the temporary standalone AIV-21 acceptance
 * mount: <CopilotSidebar/> wired to the canned fixture source, exactly as it
 * will be mounted in the App shell's 388px copilot slot.
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import CopilotSidebar from '../components/copilot/CopilotSidebar';
import { cannedFixtureSource } from './cannedSource';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CopilotSidebar transcriptSource={cannedFixtureSource()} />
  </StrictMode>,
);
