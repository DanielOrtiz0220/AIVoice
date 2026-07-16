# ADR 0002 — Vendor adapter interface

Status: accepted (2026-07-15)

## Context

AssemblyAI Universal-3.5 Pro is the chosen streaming vendor, but a bake-off
against Soniox and Speechmatics is planned (stretch), tests need a replay
source that behaves exactly like a live vendor, and vendor wire formats are
in beta and expected to shift. Consumers (store wiring, panes, copilot) must
not know anything vendor-specific.

## Decision

All transcription sources implement one interface (`src/vendor/types.ts`):

```ts
interface VendorAdapter {
  readonly vendorName: string;
  connect(config: VendorAdapterConfig): Promise<void>; // { sampleRate: 16000, encoding: 'pcm_s16le', getToken }
  disconnect(): Promise<void>;
  sendAudio(frame: Int16Array): void;
  onEvent(handler: (e: TranscriptEvent) => void): () => void;
}
```

and emit the shared `TranscriptEvent` union: `partial` (replace-per-turnId),
`final`, `speaker-correction`, `speaker-merge`, `speaker-relabel`,
`session`, `error`.

Key rules:

- **Wire-format knowledge stays inside the adapter file.** Everything
  vendor-specific — parameter names (`speech_model`, `speaker_labels`), the
  vendor's PENDING sentinel, message shapes — is isolated in e.g.
  `src/vendor/assemblyai.ts`. Live-account discrepancies are fixed there and
  documented in the README, never leaked to consumers.
- **Identity events vs. store deltas.** `speaker-merge` / `speaker-relabel`
  are identity events mapped to label-map overlay operations; they never
  append store deltas. Word-level re-attribution is a `speaker-correction`
  (event AND store delta). AssemblyAI has no native merge message, so its
  adapter SYNTHESIZES `speaker-merge` when it observes wholesale
  re-attribution of one speaker's words to another; the test fixture and
  ReplayAdapter emit them directly. This resolves the panes-vs-foundation
  contract conflict explicitly.
- **Auth is injected.** Adapters receive `getToken()` and never see API keys;
  tokens are short-lived and minted server-side.
- **Environment-agnostic.** Adapters use the standard WebSocket global so
  they run in both the browser and Node ≥20 (bake-off harness).

## Consequences

- Swapping vendors (or replaying a recorded trace) is a constructor change;
  panes/copilot/store wiring are untouched.
- Every adapter needs mapping tests from canned vendor JSON to the shared
  event union, since the union is the real contract.
- The event union must stay small and vendor-neutral; vendor extras are
  dropped or folded into optional fields (`confidence`, `language`).
