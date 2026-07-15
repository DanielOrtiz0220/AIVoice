import RecordButton from './components/RecordButton';
import SpeakerPanes from './components/SpeakerPanes';
import CopilotSidebar from './components/CopilotSidebar';
import { useLiveSession } from './live/useLiveSession';

/**
 * App shell: three regions per the design mockups —
 * topbar (record cluster), panes area, and a fixed 388px copilot column.
 * Styling tokens land in AIV-19 (src/styles/tokens.css); the live wiring
 * here is the crude Task 7 version (replaced by AIV-19/23).
 */
export default function App() {
  const session = useLiveSession();
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateRows: 'auto 1fr',
        gridTemplateColumns: '1fr 388px',
        height: '100vh',
        fontFamily: 'Inter, system-ui, sans-serif',
      }}
    >
      <header
        style={{
          gridColumn: '1 / -1',
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          padding: '8px 16px',
          borderBottom: '1px solid #333',
        }}
      >
        <strong>AIVoice</strong>
        <RecordButton session={session} />
      </header>
      <main style={{ overflow: 'auto', padding: 16 }}>
        <SpeakerPanes session={session} />
      </main>
      <aside
        style={{
          width: 388,
          borderLeft: '1px solid #333',
          overflow: 'auto',
        }}
      >
        <CopilotSidebar />
      </aside>
    </div>
  );
}
