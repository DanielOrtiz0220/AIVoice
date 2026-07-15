/**
 * SessionDocumentV1 (AIV-24, plan Task 20) — the portable, versioned session
 * snapshot behind autosave, export and import. Strictly client-side.
 *
 * Shape (pinned in the plan):
 *   { schema:"aivoice.session", version:1,
 *     metadata{sessionId,startedAt,durationMs,vendor,models[]},
 *     transcript{deltas verbatim — NEVER flattened},
 *     speakers{labels,merges},
 *     copilot{exchanges[{kind,prompt,response,model,atMs}]} }
 *
 * - build: snapshot the live store/labels/copilot history verbatim.
 * - serialize/parse: JSON round-trip; wrong schema or version>1 → typed,
 *   user-visible SessionDocumentError; unknown extra fields are tolerated.
 * - restore: NEW store via createTranscriptStore(deltas) (seq/at preserved),
 *   NEW label map via createSpeakerLabelMap(json), copilot initialMessages.
 *   The caller (SessionProvider) lands the session in state 'stopped'.
 */
import type { ClaudeModel } from '../api/client';
import type { CopilotMessage } from '../copilot/types';
import { renderFreeform } from '../copilot/prompts';
import {
  createTranscriptStore,
  type TranscriptDelta,
  type TranscriptStore,
} from '../transcript/store';
import { createSpeakerLabelMap, type SpeakerLabelMap } from '../transcript/speakers';

export const SESSION_SCHEMA = 'aivoice.session' as const;
export const SESSION_DOCUMENT_VERSION = 1 as const;

/** One settled copilot exchange (errored/streaming exchanges are excluded). */
export interface SessionExchangeV1 {
  kind: 'auto' | 'freeform';
  /** User-facing prompt: the auto-prompt text, or the freeform question. */
  prompt: string;
  response: string;
  model: ClaudeModel;
  atMs: number;
}

export interface SessionDocumentV1 {
  schema: typeof SESSION_SCHEMA;
  version: typeof SESSION_DOCUMENT_VERSION;
  metadata: {
    sessionId: string;
    startedAt: number;
    durationMs: number;
    vendor: string;
    /** Models used by the copilot, in first-use order. */
    models: ClaudeModel[];
  };
  /** Append-only deltas VERBATIM (incl. seq/at) — never flattened. */
  transcript: { deltas: TranscriptDelta[] };
  speakers: ReturnType<SpeakerLabelMap['toJSON']>;
  copilot: { exchanges: SessionExchangeV1[] };
}

export type SessionDocumentErrorCode =
  | 'invalid-json'
  | 'wrong-schema'
  | 'unsupported-version'
  | 'malformed';

/** Typed, user-visible parse failure (message is shown as-is in the UI). */
export class SessionDocumentError extends Error {
  readonly code: SessionDocumentErrorCode;
  constructor(code: SessionDocumentErrorCode, message: string) {
    super(message);
    this.name = 'SessionDocumentError';
    this.code = code;
  }
}

/**
 * Settled copilot messages → portable exchanges. Mirrors useCopilot's
 * toHistory(): streaming, errored and empty exchanges are excluded. For
 * freeform exchanges the stored prompt is the user's QUESTION (the display
 * text of the preceding user message), not the rendered wrapper — restore
 * re-renders the wrapper deterministically.
 */
export function messagesToExchanges(messages: readonly CopilotMessage[]): SessionExchangeV1[] {
  const exchanges: SessionExchangeV1[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role !== 'assistant' || m.streaming || m.error || !m.promptText || !m.text) continue;
    const prev = i > 0 ? messages[i - 1] : undefined;
    exchanges.push({
      kind: m.isAutoPrompt ? 'auto' : 'freeform',
      prompt: m.isAutoPrompt ? m.promptText : (prev?.role === 'user' ? prev.text : m.promptText),
      response: m.text,
      model: m.modelUsed,
      atMs: m.atMs,
    });
  }
  return exchanges;
}

let restoreIdCounter = 0;

/**
 * Portable exchanges → copilot initialMessages (the exact list shape
 * useCopilot renders and replays as history). Freeform exchanges expand to
 * user + assistant messages; auto exchanges to the assistant message only.
 */
export function exchangesToMessages(exchanges: readonly SessionExchangeV1[]): CopilotMessage[] {
  const messages: CopilotMessage[] = [];
  for (const ex of exchanges) {
    restoreIdCounter += 1;
    if (ex.kind === 'freeform') {
      messages.push({
        id: `restored-u-${restoreIdCounter}`,
        role: 'user',
        text: ex.prompt,
        modelUsed: ex.model,
        isAutoPrompt: false,
        streaming: false,
        atMs: ex.atMs,
      });
    }
    messages.push({
      id: `restored-a-${restoreIdCounter}`,
      role: 'assistant',
      text: ex.response,
      modelUsed: ex.model,
      isAutoPrompt: ex.kind === 'auto',
      streaming: false,
      promptText: ex.kind === 'auto' ? ex.prompt : renderFreeform(ex.prompt),
      atMs: ex.atMs,
    });
  }
  return messages;
}

export interface BuildSessionDocumentInput {
  sessionId: string;
  startedAt: number;
  durationMs: number;
  vendor: string;
  deltas: readonly TranscriptDelta[];
  labels: SpeakerLabelMap;
  messages: readonly CopilotMessage[];
}

export function buildSessionDocument(input: BuildSessionDocumentInput): SessionDocumentV1 {
  const exchanges = messagesToExchanges(input.messages);
  const models: ClaudeModel[] = [];
  for (const ex of exchanges) if (!models.includes(ex.model)) models.push(ex.model);
  return {
    schema: SESSION_SCHEMA,
    version: SESSION_DOCUMENT_VERSION,
    metadata: {
      sessionId: input.sessionId,
      startedAt: input.startedAt,
      durationMs: input.durationMs,
      vendor: input.vendor,
      models,
    },
    transcript: { deltas: [...input.deltas] }, // verbatim, incl. seq/at
    speakers: input.labels.toJSON(),
    copilot: { exchanges },
  };
}

/** Pretty for export files; compact for the autosave slot. */
export function serializeSessionDocument(
  doc: SessionDocumentV1,
  opts?: { pretty?: boolean },
): string {
  return (opts?.pretty ?? true) ? JSON.stringify(doc, null, 2) : JSON.stringify(doc);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function malformed(what: string): SessionDocumentError {
  return new SessionDocumentError(
    'malformed',
    `This AIVoice session file is malformed (${what}).`,
  );
}

/**
 * Parse + validate an exported/autosaved document. Unknown EXTRA fields are
 * tolerated (dropped); wrong schema or a newer version is a typed error with
 * a user-visible message.
 */
export function parseSessionDocument(text: string): SessionDocumentV1 {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SessionDocumentError('invalid-json', 'This file is not valid JSON.');
  }
  if (!isRecord(raw) || raw.schema !== SESSION_SCHEMA) {
    throw new SessionDocumentError(
      'wrong-schema',
      'This file is not an AIVoice session export.',
    );
  }
  if (raw.version !== SESSION_DOCUMENT_VERSION) {
    if (typeof raw.version === 'number' && raw.version > SESSION_DOCUMENT_VERSION) {
      throw new SessionDocumentError(
        'unsupported-version',
        `This session was exported by a newer AIVoice (format v${raw.version}); this app reads v${SESSION_DOCUMENT_VERSION}.`,
      );
    }
    throw malformed(`unsupported version ${String(raw.version)}`);
  }

  const metadata = raw.metadata;
  if (
    !isRecord(metadata) ||
    typeof metadata.sessionId !== 'string' ||
    typeof metadata.startedAt !== 'number' ||
    typeof metadata.durationMs !== 'number' ||
    typeof metadata.vendor !== 'string' ||
    !Array.isArray(metadata.models)
  ) {
    throw malformed('metadata');
  }
  const transcript = raw.transcript;
  if (!isRecord(transcript) || !Array.isArray(transcript.deltas)) throw malformed('transcript');
  for (const d of transcript.deltas) {
    if (!isRecord(d) || typeof d.seq !== 'number' || typeof d.at !== 'number' || typeof d.kind !== 'string') {
      throw malformed('transcript delta');
    }
  }
  const speakers = raw.speakers;
  if (!isRecord(speakers) || !isRecord(speakers.labels) || !Array.isArray(speakers.merges)) {
    throw malformed('speakers');
  }
  const copilot = raw.copilot;
  if (!isRecord(copilot) || !Array.isArray(copilot.exchanges)) throw malformed('copilot');
  for (const ex of copilot.exchanges) {
    if (
      !isRecord(ex) ||
      (ex.kind !== 'auto' && ex.kind !== 'freeform') ||
      typeof ex.prompt !== 'string' ||
      typeof ex.response !== 'string' ||
      typeof ex.model !== 'string' ||
      typeof ex.atMs !== 'number'
    ) {
      throw malformed('copilot exchange');
    }
  }

  // Re-assemble ONLY the known fields — unknown extras are tolerated/dropped.
  return {
    schema: SESSION_SCHEMA,
    version: SESSION_DOCUMENT_VERSION,
    metadata: {
      sessionId: metadata.sessionId,
      startedAt: metadata.startedAt,
      durationMs: metadata.durationMs,
      vendor: metadata.vendor,
      models: metadata.models.filter((m): m is ClaudeModel => typeof m === 'string'),
    },
    transcript: { deltas: transcript.deltas as TranscriptDelta[] },
    speakers: {
      labels: Object.fromEntries(
        Object.entries(speakers.labels).filter(([, v]) => typeof v === 'string'),
      ) as Record<string, string>,
      merges: (speakers.merges as unknown[])
        .filter(
          (m): m is { from: string; into: string } =>
            isRecord(m) && typeof m.from === 'string' && typeof m.into === 'string',
        )
        .map((m) => ({ from: m.from, into: m.into })),
    },
    copilot: {
      exchanges: (copilot.exchanges as SessionExchangeV1[]).map((ex) => ({
        kind: ex.kind,
        prompt: ex.prompt,
        response: ex.response,
        model: ex.model,
        atMs: ex.atMs,
      })),
    },
  };
}

export interface RestoredSession {
  store: TranscriptStore;
  labels: SpeakerLabelMap;
  /** initialMessages for the copilot sidebar. */
  messages: CopilotMessage[];
  metadata: SessionDocumentV1['metadata'];
}

/** Exact restore: NEW instances seeded verbatim; the caller lands 'stopped'. */
export function restoreSessionDocument(doc: SessionDocumentV1): RestoredSession {
  return {
    store: createTranscriptStore(doc.transcript.deltas),
    labels: createSpeakerLabelMap(doc.speakers),
    messages: exchangesToMessages(doc.copilot.exchanges),
    metadata: { ...doc.metadata, models: [...doc.metadata.models] },
  };
}
