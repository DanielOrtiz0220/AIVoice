/**
 * Batch diarization repair orchestrator (AIV-25, plan Task 22).
 *
 * Entry point for the session controller (Task 19): on Stop, when the
 * session buffer holds >= MIN_REPAIR_AUDIO_MS of audio, call
 *
 *   const result = await runBatchRepair({
 *     wavBlob: sessionBuffer.toWavBlob(),   // src/audio/session-buffer.ts
 *     store,                                // the session TranscriptStore
 *   });
 *
 * Flow: upload the WAV to POST /api/repair (server-side ElevenLabs Scribe v2
 * batch call — see server/index.ts) → diff the batch transcript against the
 * live store (src/repair/diff.ts, pure) → append the corrective deltas.
 *
 * Fail-soft by contract: any API/network/shape error returns a
 * `{ status:'error' }` notice value and leaves the transcript untouched.
 * Never throws.
 */
import { micOnlyDeltas } from '../transcript/chronology';
import type { TranscriptStore } from '../transcript/store';
import {
  computeRepairDeltas,
  normalizeBatchResponse,
  type ScribeResponse,
} from './diff';

/** Skip the repair below this much buffered audio (vendor needs real speech). */
export const MIN_REPAIR_AUDIO_MS = 5000;

export type RepairResult =
  | {
      status: 'applied';
      speakerCorrections: number;
      textCorrections: number;
      /** Batch words considered — surfaced for the UI notice / logging. */
      batchWordCount: number;
    }
  | { status: 'no-changes'; batchWordCount: number }
  | { status: 'error'; message: string };

export interface RunBatchRepairOptions {
  wavBlob: Blob;
  store: TranscriptStore;
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

/** Upload → diff → append corrective deltas. Fail-soft; never throws. */
export async function runBatchRepair(options: RunBatchRepairOptions): Promise<RepairResult> {
  const { wavBlob, store } = options;
  const fetchImpl = options.fetchImpl ?? fetch;

  let response: ScribeResponse;
  try {
    const form = new FormData();
    form.append('file', wavBlob, 'session.wav');
    const res = await fetchImpl('/api/repair', { method: 'POST', body: form });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      return { status: 'error', message: `repair upload failed: ${res.status} ${detail}`.trim() };
    }
    response = (await res.json()) as ScribeResponse;
  } catch (e) {
    return { status: 'error', message: `repair request failed: ${(e as Error).message}` };
  }

  if (!Array.isArray(response.words)) {
    return { status: 'error', message: 'repair response missing words[]' };
  }

  try {
    const batchWords = normalizeBatchResponse(response);
    // Two-stream sessions: the session buffer tees MIC frames only, so the
    // diff must only see mic-stream deltas — tab turns are never "repaired"
    // against audio they are not in. Identity for single-stream sessions.
    const deltas = computeRepairDeltas(micOnlyDeltas(store.getDeltas()), batchWords);
    if (deltas.length === 0) {
      return { status: 'no-changes', batchWordCount: batchWords.length };
    }
    let speakerCorrections = 0;
    let textCorrections = 0;
    for (const d of deltas) {
      store.append(d);
      if (d.kind === 'speaker-correction') speakerCorrections++;
      else textCorrections++;
    }
    return {
      status: 'applied',
      speakerCorrections,
      textCorrections,
      batchWordCount: batchWords.length,
    };
  } catch (e) {
    // Diff is pure and appends happen last, so a throw here means the
    // transcript is either untouched or already consistently extended;
    // surface the notice either way.
    return { status: 'error', message: `repair diff failed: ${(e as Error).message}` };
  }
}
