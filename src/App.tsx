import { useMemo, type ReactNode } from 'react';
import RecordButton from './components/RecordButton';
import CopilotSidebar from './components/copilot/CopilotSidebar';
import DownloadTranscriptButton from './components/DownloadTranscriptButton';
import ExportSessionButton from './components/ExportSessionButton';
import ImportSessionButton from './components/ImportSessionButton';
import ResumePrompt from './components/ResumePrompt';
import SessionLibrary from './components/SessionLibrary';
import TabCaptureToggle from './components/TabCaptureToggle';
import PanesArea from './panes/PanesArea';
import TailStrip from './panes/TailStrip';
import MergeToast from './panes/MergeToast';
import { useMergePipeline, type MergePipeline } from './panes/useMergePipeline';
import { usePaneModel } from './panes/usePaneModel';
import { SessionProvider, useSession } from './session/SessionProvider';
import { createLiveSource } from './copilot/liveSource';
import type { TranscriptSource } from './copilot/types';
import type { RepairResult } from './repair/batch-repair';

/**
 * App shell per the design mockups (main-*.html): `.app` grid with the main
 * column (topbar + `.work` panes area) and a fixed 388px copilot aside.
 *
 * Everything hangs off the AIV-23 SessionProvider: the pane model folds the
 * session's store + label overlay (+ in-flight partials), the copilot reads
 * the live transcript source (fresh history per sessionId), and the topbar
 * hosts the record cluster with the Download slot. Source selection
 * (?source=live|replay|fixture) lives inside the provider.
 */

/** Empty source for the pre-first-session copilot (store not built yet). */
const EMPTY_SOURCE: TranscriptSource = {
  entries: () => [],
  labels: { labelFor: () => 'Speaker ?' },
};

function Topbar({ downloadSlot, toggleSlot }: { downloadSlot?: ReactNode; toggleSlot?: ReactNode }) {
  return (
    <div className="topbar">
      <div className="brand">
        <div className="mark" aria-hidden="true">
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
          >
            <path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
            <path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v4" />
          </svg>
        </div>
        <span className="name">
          AI<b>Voice</b>
        </span>
      </div>
      <div className="spacer" />
      <div className="rec-cluster">
        {toggleSlot}
        <RecordButton downloadSlot={downloadSlot} />
      </div>
    </div>
  );
}

/** Dismissible tab-capture notice (AIV-25 two-stream): picker denied /
 *  share ended mid-session / tab stream error — the mic keeps recording. */
function TabNotice({ text, onDismiss }: { text: string; onDismiss: () => void }) {
  return (
    <div className="toast" role="status" data-testid="tab-notice">
      <span className="msg">{text}</span>
      <button type="button" className="undo" onClick={onDismiss} aria-label="Dismiss notice">
        Dismiss
      </button>
    </div>
  );
}

/** Batch-repair outcome from the last Stop (AIV-25) — non-blocking notice. */
function RepairNotice({ notice }: { notice: RepairResult }) {
  const text =
    notice.status === 'applied'
      ? `Transcript refined: ${notice.speakerCorrections} speaker + ${notice.textCorrections} text correction(s) from the batch pass.`
      : notice.status === 'no-changes'
        ? 'Batch pass confirmed the live transcript — no corrections needed.'
        : `Batch repair unavailable: ${notice.message}`;
  return (
    <div className="toast" role="status" data-testid="repair-notice">
      <span className="msg">{text}</span>
    </div>
  );
}

function AppShell() {
  const session = useSession();
  const { phase, store, labels, partials, version, sessionId, startedAt, durationMs } = session;
  const recording = phase === 'recording' || phase === 'connecting';

  // ONE merge pipeline for vendor + manual merges (AIV-19 Task 11); vendor
  // speaker-merge events route here through the provider's ref.
  const merges: MergePipeline = useMergePipeline(labels);
  session.vendorMergeRef.current = (fromId, intoId) =>
    merges.requestMerge(fromId, intoId, { manual: false });

  // Real pane model (Task 10) over the session's store + label overlay.
  const model = usePaneModel({ store, labels, partials, version });

  // Copilot reads the live transcript; keyed by sessionId so Start mounts a
  // fresh sidebar (empty history) while Stop retains the current one.
  const transcriptSource = useMemo(
    () => (store && labels ? createLiveSource(store, labels) : EMPTY_SOURCE),
    [store, labels],
  );

  const countText =
    model.panes.length > 0
      ? phase === 'stopped'
        ? `${model.panes.length} speakers · final transcript`
        : `${model.panes.length} discovered${recording ? ' · live' : ''}`
      : recording
        ? 'listening…'
        : 'no session';

  return (
    <div className="app" data-session-id={sessionId ?? ''}>
      <div className="main">
        <Topbar
          toggleSlot={session.source.source === 'live' ? <TabCaptureToggle /> : undefined}
          downloadSlot={
            <>
              {store && labels && startedAt !== null ? (
                <DownloadTranscriptButton
                  store={store}
                  labels={labels}
                  startedAt={startedAt}
                  durationMs={durationMs ?? undefined}
                />
              ) : (
                <button
                  type="button"
                  className="icon-btn"
                  disabled
                  aria-label="Download transcript"
                >
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M12 3v12m0 0l-4-4m4 4l4-4M5 21h14" />
                  </svg>
                  Download
                </button>
              )}
              <ExportSessionButton />
              <ImportSessionButton />
              <SessionLibrary />
            </>
          }
        />
        <PanesArea
          panes={model.panes}
          countText={countText}
          emptyState={recording ? 'listening' : 'idle'}
          tailSlot={model.tail.length > 0 ? <TailStrip words={model.tail} /> : undefined}
          interactions={
            labels
              ? {
                  onRename: (speakerId, label) => labels.rename(speakerId, label),
                  onMergeInto: (fromId, intoId) =>
                    merges.requestMerge(fromId, intoId, { manual: true }),
                }
              : undefined
          }
          ghostingIds={merges.ghostingIds}
          toastSlot={
            merges.toasts.length > 0 || session.repairNotice || session.tabNotice ? (
              <>
                {merges.toasts.map((toast) => (
                  <MergeToast
                    key={toast.id}
                    toast={toast}
                    onUndo={merges.undo}
                    onDismiss={merges.dismiss}
                  />
                ))}
                {session.repairNotice && <RepairNotice notice={session.repairNotice} />}
                {session.tabNotice && (
                  <TabNotice text={session.tabNotice} onDismiss={session.dismissTabNotice} />
                )}
              </>
            ) : undefined
          }
        />
      </div>
      <aside className="sidebar" aria-label="Copilot sidebar">
        <CopilotSidebar
          key={sessionId ?? 'no-session'}
          transcriptSource={transcriptSource}
          initialMessages={session.initialCopilotMessages ?? undefined}
          onHistoryChange={session.onCopilotHistoryChange}
        />
      </aside>
      <ResumePrompt />
    </div>
  );
}

export default function App() {
  return (
    <SessionProvider>
      <AppShell />
    </SessionProvider>
  );
}
