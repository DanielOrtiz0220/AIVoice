/**
 * TEMPORARY crude live wiring (plan Tasks 6/7) — replaced by the real
 * SessionProvider/controller in AIV-23 and the panes UI in AIV-19.
 *
 * RecordButton → startCapture → AssemblyAIAdapter → TranscriptStore →
 * serializeForPrompt, with in-flight (PENDING) partials shown separately.
 */
import { useCallback, useRef, useState } from 'react';
import {
  startCapture,
  stopCapture,
  MicrophonePermissionError,
  type CaptureHandle,
} from '../audio/capture';
import { AssemblyAIAdapter } from '../vendor/assemblyai';
import type { TranscriptEvent } from '../vendor/types';
import { createTranscriptStore, type TranscriptStore } from '../transcript/store';
import { createSpeakerLabelMap, type SpeakerLabelMap } from '../transcript/speakers';
import { serializeForPrompt } from '../transcript/serialize';
import { mintAssemblyAIToken } from '../api/client';
import { createSessionBuffer, type SessionBuffer } from '../audio/session-buffer';
import { runBatchRepair, MIN_REPAIR_AUDIO_MS, type RepairResult } from '../repair/batch-repair';

export type LiveState = 'idle' | 'connecting' | 'recording' | 'stopping' | 'error';

/**
 * Dev-only input source for machines without a microphone (e.g. the CI
 * sandbox): `?input=fixture` paces /fixture.wav (16 kHz mono s16le) through
 * the adapter in 50 ms frames instead of capturing the mic. The rest of the
 * pipeline (token mint → WS → parser → store → UI) is identical.
 */
function useFixtureInput(): boolean {
  return new URLSearchParams(window.location.search).get('input') === 'fixture';
}

async function startFixtureInput(
  onFrame: (frame: Int16Array) => void,
): Promise<CaptureHandle> {
  const res = await fetch('/fixture.wav');
  if (!res.ok) throw new Error(`fixture fetch failed: ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const pcm = new Int16Array(bytes.buffer, 44); // skip 44-byte WAV header
  let offset = 0;
  const FRAME = 800;
  const timer = setInterval(() => {
    if (offset >= pcm.length) {
      onFrame(new Int16Array(FRAME)); // trailing silence so turns finalize
      return;
    }
    onFrame(pcm.subarray(offset, Math.min(offset + FRAME, pcm.length)));
    offset += FRAME;
  }, 50);
  return {
    contextSampleRate: 16000,
    async stop() {
      clearInterval(timer);
    },
  };
}

export interface LiveSession {
  state: LiveState;
  error: string | null;
  /** serializeForPrompt over the store — finalized lines. */
  serialized: string;
  /** Current in-flight partial turns (PENDING), newest last. */
  pendingLines: string[];
  /**
   * AIV-25 batch-repair notice from the last stop (null until one runs).
   * Optional so fixture/demo LiveSession literals need not provide it.
   */
  repairNotice?: RepairResult | null;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export function useLiveSession(): LiveSession {
  const [state, setState] = useState<LiveState>('idle');
  const [error, setError] = useState<string | null>(null);
  const [serialized, setSerialized] = useState('');
  const [pendingLines, setPendingLines] = useState<string[]>([]);
  const [repairNotice, setRepairNotice] = useState<RepairResult | null>(null);

  const adapterRef = useRef<AssemblyAIAdapter | null>(null);
  const captureRef = useRef<CaptureHandle | null>(null);
  const fixtureInput = useFixtureInput();
  const storeRef = useRef<TranscriptStore | null>(null);
  const labelsRef = useRef<SpeakerLabelMap | null>(null);
  // AIV-25 Task 22 TEMPORARY wiring (the real owner is Task 19's session
  // controller): tee capture frames into a session buffer; on stop, when
  // enough audio is buffered, run the batch diarization repair.
  const bufferRef = useRef<SessionBuffer | null>(null);

  const start = useCallback(async () => {
    if (adapterRef.current) return;
    setError(null);
    setState('connecting');

    // Restart = construct NEW store + labels (no reset by design, ADR 0001).
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    storeRef.current = store;
    labelsRef.current = labels;
    bufferRef.current = createSessionBuffer(); // fresh audio buffer per session
    setSerialized('');
    setPendingLines([]);
    setRepairNotice(null);

    // Debug assert (Task 7 acceptance): the store is never mutated —
    // deltas stay frozen and the log length only grows.
    let lastLength = 0;
    const refresh = () => {
      const deltas = store.getDeltas();
      if (deltas.length < lastLength) {
        throw new Error(`store invariant violated: length shrank ${lastLength} -> ${deltas.length}`);
      }
      lastLength = deltas.length;
      if (deltas.some((d) => !Object.isFrozen(d))) {
        throw new Error('store invariant violated: unfrozen delta');
      }
      setSerialized(serializeForPrompt(deltas, labels));
    };
    store.subscribe(refresh);
    labels.subscribe(refresh);

    const partials = new Map<string, string>(); // turnId → current partial text
    const adapter = new AssemblyAIAdapter();
    adapterRef.current = adapter;

    adapter.onEvent((e: TranscriptEvent) => {
      switch (e.type) {
        case 'partial': {
          partials.set(
            e.turnId,
            e.words.map((w) => w.text).join(' '),
          );
          setPendingLines([...partials.values()]);
          break;
        }
        case 'final': {
          partials.delete(e.turnId);
          setPendingLines([...partials.values()]);
          const first = e.words.find((w) => w.speakerId !== null);
          const attribution = first ? 'FINALIZED' : 'PENDING';
          store.append({
            kind: 'turn-final',
            turnId: e.turnId,
            speakerId: first?.speakerId ?? null,
            attribution,
            text: e.text,
            words: e.words,
          });
          break;
        }
        case 'speaker-correction': {
          const first = e.words.find((w) => w.speakerId !== null);
          if (first?.speakerId) {
            store.append({
              kind: 'speaker-correction',
              turnId: e.turnId,
              speakerId: first.speakerId,
            });
          }
          break;
        }
        // Identity events → label-map overlay only (never store deltas).
        case 'speaker-merge':
          labels.merge(e.fromId, e.intoId);
          break;
        case 'speaker-relabel':
          labels.relabel(e.fromId, e.toId);
          break;
        case 'session':
          if (e.state === 'open') setState('recording');
          break;
        case 'error':
          setError(e.error.message);
          if (e.fatal) setState('error');
          break;
      }
    });

    try {
      await adapter.connect({
        sampleRate: 16000,
        encoding: 'pcm_s16le',
        getToken: mintAssemblyAIToken,
      });
      const onFrame = (frame: Int16Array) => {
        bufferRef.current?.append(frame); // tee for the AIV-25 repair pass
        adapter.sendAudio(frame);
      };
      captureRef.current = fixtureInput
        ? await startFixtureInput(onFrame)
        : await startCapture(onFrame);
      setState('recording');
    } catch (err) {
      adapterRef.current = null;
      await adapter.disconnect().catch(() => {});
      setError(
        err instanceof MicrophonePermissionError
          ? 'Microphone permission denied — allow mic access and try again.'
          : (err as Error).message,
      );
      setState('error');
    }
  }, [fixtureInput]);

  const stop = useCallback(async () => {
    const adapter = adapterRef.current;
    if (!adapter) return;
    setState('stopping');
    if (captureRef.current) {
      await captureRef.current.stop();
      captureRef.current = null;
    }
    await stopCapture();
    await adapter.disconnect();
    adapterRef.current = null;

    // AIV-25 batch diarization repair: with >= ~5 s of buffered audio,
    // re-transcribe via ElevenLabs Scribe v2 (server-side /api/repair) and
    // append corrective deltas. Fail-soft — errors become a notice, the
    // transcript is untouched.
    const buffer = bufferRef.current;
    const store = storeRef.current;
    if (buffer && store && buffer.durationMs() >= MIN_REPAIR_AUDIO_MS) {
      const result = await runBatchRepair({ wavBlob: buffer.toWavBlob(), store });
      setRepairNotice(result);
    }

    setState('idle');
  }, []);

  return { state, error, serialized, pendingLines, repairNotice, start, stop };
}
