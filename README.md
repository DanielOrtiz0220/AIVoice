# AIVoice

AIVoice is a browser-based proof of concept for real-time, multi-speaker transcription with an AI copilot grounded in the live transcript. Press one button and all room audio is recorded and transcribed live with speaker diarization (automatically labeling who said what) across multiple languages, including speakers who switch languages mid-sentence. Each speaker discovered in the audio gets their own pane in the user interface. A right-hand sidebar, styled like an AI chat panel, offers a "What are your thoughts?" button that runs an automatic prompt answering the latest proposal in the conversation, plus a free-form chat input - both grounded in the full rolling transcript.

## Status

In build (branch `vorflux/aivoice-poc`). Research is complete and the foundation (env, scaffold, transcript contracts, audio capture, AssemblyAI adapter) is implemented. Issues and planning live in a Linear workspace, not GitHub issues.

## Running it

```bash
cp .env.example .env   # fill in keys (see comments in the file)
npm install
npm run dev            # the single run command — boots server (:8787) + web (:5173)
```

Other scripts: `npm test` (Vitest), `npm run smoke` (live provisioning checks), `npm run build`.

### Stack choices

- **Hono** for the token/proxy server: tiny, typed, Fetch-API-native (so piping a streamed upstream `Response` body through verbatim is a one-liner), and runs on plain Node ≥20 via `@hono/node-server`. The server exists only because API keys must not ship to the browser — it mints short-lived AssemblyAI temp tokens (`POST /api/assemblyai-token`) and proxies the Anthropic Messages API (`POST /api/claude`).
- **SSE passthrough** for Claude: the server forwards the client's request body byte-for-byte (only injecting `x-api-key` + `anthropic-version` headers and enforcing a model allowlist of `claude-opus-4-8` / `claude-sonnet-5`) and pipes Anthropic's `text/event-stream` response back unmodified. Never mutating the body keeps the prompt prefix byte-stable, which is what makes Anthropic `cache_control` prompt caching work. Prompt assembly is client-side — prompts aren't secret; keys are.
- **Vite dev proxy**: the web app calls same-origin `/api/*`; Vite proxies to `:8787`. No key or vendor URL ever appears in browser code.

## Provisioning & smoke tests

`npm run smoke` verifies the connected accounts with real keys (values never printed):

1. **AssemblyAI**: mints a temp streaming token and asserts 200 + non-empty token.
2. **Anthropic**: minimal Messages call with `claude-sonnet-5`, falling back to `claude-opus-4-8`. If the live account rejects both ticket model IDs, the script prints the account's available model list and flags the IDs as *verify against live account* instead of failing the scaffold.

Recorded results (live run, 2026-07-15):

- AssemblyAI temp token minted OK. **Live-wire note:** the v3 token mint endpoint (`https://streaming.assemblyai.com/v3/token?expires_in_seconds=60`) is a **GET** — POST returns 405. The client-facing contract remains `POST /api/assemblyai-token`; the method discrepancy is isolated in `server/index.ts` and `scripts/smoke.ts`.
- Anthropic Messages call succeeded with `claude-sonnet-5` (streaming SSE verified through `/api/claude`), so no fallback was needed.

**Universal-3.5 Pro diarization beta caveat:** token minting alone does not prove streaming-diarization entitlement. The Universal-3.5 Pro streaming diarization beta must be confirmed/enabled by a human in the AssemblyAI dashboard; only a live WebSocket session proves it (see "Live wire findings" below for what the live session established).

## Live wire findings (verified against the live account, 2026-07-15)

Established by streaming the bundled two-voice 16 kHz PCM fixture (`fixtures/audio/two-speaker-16k.pcm`, generated with two ElevenLabs TTS voices) through the real v3 WebSocket via `npx tsx scripts/live-adapter-check.ts`:

- **`speech_model` value:** the live account accepts **`universal-3-5-pro`** (dashes, not dots — the ticket's "Universal-3.5 Pro" spelled `universal-3.5-pro` is rejected with error 3006). The server's validation message lists the valid values: `universal-streaming-english`, `universal-streaming-multilingual`, `whisper-rt`, `u3-rt-pro`, `u3-rt-pro-beta-1`, `u3-rt-agent`, `universal-3-5-pro`.
- **Diarization params accepted:** `speaker_labels=true` was accepted and echoed back in the `Begin` message configuration (`"speaker_labels": true`) — the diarization beta is live on this account. The live run produced 2 `final` turns with two distinct speakers.
- **Per-word speaker field:** v3 `Turn` messages carry the speaker on each word as **`words[].speaker`**, with values like `"A"`, `"B"`.
- **PENDING sentinel:** in the live run, words that were not yet finalized (`word_is_final: false`) had the `speaker` field **absent** — absence/null is the observed "not yet attributed" state and maps to `attribution: 'PENDING'` in the adapter. No explicit `"PENDING"` string value was observed, but the adapter also treats `PENDING`/`UNKNOWN` string sentinels as PENDING defensively.
- **Temp tokens are single-use** and the v3 token mint is a **GET** (POST → 405). Reusing a token yields WS close 1008 "Unauthorized Connection: Invalid API key" — mint a fresh token per connection.

All of these live only in `src/vendor/assemblyai.ts`, `server/index.ts` and `scripts/` — consumers see the vendor-neutral `TranscriptEvent` union.

### Live wire findings — Speechmatics (verified 2026-07-15, AIV-25 bake-off)

Established with the real key via `npm run bakeoff` (168 s, 3-voice fixture) against `wss://eu2.rt.speechmatics.com/v2`:

- **JWT mint:** `POST https://mp.speechmatics.com/v1/api_keys?type=rt` with `Authorization: Bearer <long-lived key>` and body `{"ttl": <seconds>}` returns **201 `{ apikey_id, key_value }`**; `key_value` is the JWT and goes on the WS URL as `?jwt=…`. Exposed to clients as `POST /api/speechmatics-token`.
- **Handshake:** client sends `StartRecognition` after socket open; server acks with `RecognitionStarted { id }` before accepting audio. Audio is raw binary frames (no JSON envelope); shutdown is `EndOfStream { last_seq_no }` → `EndOfTranscript`.
- **Config accepted:** `transcription_config { language:'en', enable_partials:true, max_delay:1, max_delay_mode:'flexible', diarization:'speaker' }` — `max_delay:1` is pinned for the bake-off (default 4 s is too slow for a latency comparison).
- **Per-word speaker field:** `results[].alternatives[0].speaker` with labels **`S1`, `S2`, `S3`, …** (`UU` = unidentified, mapped to PENDING). Timestamps are **seconds** (converted to ms in the adapter). Punctuation arrives as separate `type:'punctuation'` results with `attaches_to:'previous'`.
- **Cadence:** finals arrive word-by-word (~325 `AddTranscript` messages for 457 words) rather than per-utterance; the diarization was flawless on the TTS fixture (100% word attribution, 3/3 speakers).

Soniox (`src/vendor/soniox.ts`) is built to the public docs and unit-tested against canned message fixtures only — **no key was provisioned (user decision), so its field names are unverified live** and `npm run bakeoff` renders it as SKIPPED.

## Vendor bake-off (AIV-25)

`npm run bakeoff` paces `fixtures/bakeoff/reference.wav` (16 kHz mono, ~2.8 min, 3 distinct ElevenLabs voices, ground truth exact by construction in `fixtures/bakeoff/reference.json`) through each adapter at real time and writes `docs/bakeoff-report.md`. Latest live run (2026-07-15):

| Vendor | Word attribution accuracy | Speakers | Final-word latency median / p90 |
|---|---|---|---|
| AssemblyAI (universal-3-5-pro) | 97.1% | 3/3 | 4677 ms / 8104 ms |
| Speechmatics (RT, max_delay 1 s) | 100% | 3/3 | 1051 ms / 1325 ms |
| Soniox (stt-rt-v5) | SKIPPED (no API key) | — | — |

## Batch diarization repair (AIV-25, Task 22)

After a session stops, the full buffered audio is re-transcribed with the **ElevenLabs Scribe v2 BATCH endpoint** (Scribe v2 *realtime* does not support diarization) and the result is diffed against the live transcript. Corrections land as newly appended `speaker-correction` / `text-correction {origin:'batch-repair'}` deltas — the append-only store is never mutated, so panes, copilot and export all pick up the fix with no interface change.

Wire contract (verified live 2026-07-15):

- `POST https://api.elevenlabs.io/v1/speech-to-text`, header `xi-api-key: <key>`, multipart fields `file=<wav>`, `model_id=scribe_v2`, `diarize=true`, `timestamps_granularity=word`.
- 200 response: `{ language_code, language_probability, text, words[], transcription_id, audio_duration_secs }`; `words[]` entries are `{ text, start, end, type, speaker_id, logprob }` with timestamps in **seconds**, `type` `word`/`spacing` (spacing carries the whitespace between words), `speaker_id` `speaker_0`, `speaker_1`, ….

Pieces:

- `src/audio/session-buffer.ts` — tees the 16 kHz Int16 capture frames into memory (~1.9 MB/min, fine for a PoC); `toWavBlob()` emits the canonical 44-byte RIFF header + PCM.
- `server/index.ts` `POST /api/repair` — accepts the multipart WAV and forwards it to ElevenLabs server-side (the key never reaches the browser). Vendor errors come back as typed JSON, never a crash.
- `src/repair/diff.ts` — pure: normalizes both transcripts, aligns live↔batch words by timestamp overlap (order-preserving token-match fallback for clock drift), majority-votes a batch-speaker→live-speakerId map, and emits corrections only where attribution differs or text differs materially (whitespace/punctuation/case-insensitive). Zero deltas when the transcripts agree.
- `src/repair/batch-repair.ts` — `runBatchRepair({wavBlob, store})`: upload → diff → append; fail-soft (`{status:'error'}` notice, transcript untouched).
- `fixtures/repair/*.json` — committed fixture pair for the diff tests: a trimmed **real** Scribe v2 response for the first 61 s of `fixtures/bakeoff/reference.wav` plus a derived live-style transcript with seeded divergences.

**Integration point (Task 19 — session controller):** on Start create `createSessionBuffer()` and tee every capture frame into it; on Stop, when `buffer.durationMs() >= MIN_REPAIR_AUDIO_MS` (5 s), call `runBatchRepair({wavBlob: buffer.toWavBlob(), store})` and surface the returned notice; on Restart call `buffer.clear()`. Until Task 19 lands, the crude Task 7 wiring in `src/live/useLiveSession.ts` does exactly this (see `repairNotice`).

## Security posture (PoC)

The Hono server fronts real vendor keys, so `/api/*` is gated even in this PoC (review hardening pass):

- **Same-origin enforcement** — requests carrying an `Origin`/`Referer` must match the effective request host (`X-Forwarded-Host` from the Vite/preview proxy, else `Host`) or an origin listed in the optional `ALLOWED_ORIGINS` env var (comma-separated full origins). Browsers attach `Origin` to all cross-site fetches, so other sites cannot script these endpoints. Requests with no `Origin`/`Referer` (curl, scripts) are allowed — this is deliberate PoC pragmatism, not auth.
- **Per-IP rate limiting** — in-memory token bucket (120 burst, 2 req/s refill) keyed on the first `X-Forwarded-For` hop; excess returns 429.
- **Body-size caps** — 5 MB for JSON bodies (`/api/claude` prompts), ~61 MB for `/api/repair` uploads, checked against `Content-Length` before parsing and against actual parsed bytes after.
- **`/api/repair` upload validation** — multipart-only (415 otherwise), file capped at 60 MB (≈30 min of 16 kHz mono s16le), WAV magic/format check (RIFF/WAVE, PCM, mono, 16 kHz, 16-bit — exactly what `src/audio/session-buffer.ts` produces), 5-minute upstream timeout, and generic upstream error responses (vendor error bodies are logged server-side, never echoed to clients).
- **Vite dev server** — binds 0.0.0.0 for the sandbox preview proxy but restricts `allowedHosts` to `localhost` + `.vorflux.com` (was `true`).

**What production would need instead:** real authentication (per-user sessions/bearer tokens) in front of every key-backed endpoint, TLS end-to-end, persistent rate limiting, and vendor-side spend caps. The origin check alone does not stop a non-browser attacker who can reach the server directly.

## Architecture & contracts

```
mic ─ getUserMedia ─ AudioWorklet (ctx rate → 16 kHz Int16, 50 ms frames)
        src/audio/capture.ts + pcm-worklet.ts (DSP reference: downsample.ts)
   └→ VendorAdapter (src/vendor/assemblyai.ts, WS wss://…/v3/ws)
        auth: getToken() → POST /api/assemblyai-token → 60 s single-use temp token
   └→ TranscriptEvent union (src/vendor/types.ts)
        partial / final / speaker-correction        → store deltas
        speaker-merge / speaker-relabel (identity)  → label-map overlay only
   └→ TranscriptStore (src/transcript/store.ts, append-only, frozen deltas)
      + SpeakerLabelMap (src/transcript/speakers.ts, rename/merge/relabel overlay)
   └→ serializeForPrompt (src/transcript/serialize.ts) → "Speaker 2: …" lines
        deterministic; append-stable prefix (protects Claude cache_control);
        corrections/renames rewrite from the divergence point only
   └→ UI (crude Task 7 wiring in src/live/useLiveSession.ts — replaced by
        the AIV-19 panes and the AIV-23 SessionProvider)
```

Key invariants (see `CONTEXT.md`, `docs/adr/0001`, `docs/adr/0002`):

- **Append-only store**: `append()` is the only mutation; deltas are deep-frozen; corrections are new deltas referencing the original `turnId`; no `reset()` — restart constructs a new store.
- **Identity vs. correction**: vendor merges/relabels are label-map overlay operations (never store deltas); word-level re-attribution is a `speaker-correction` delta.
- **PENDING is visible**: in-flight/unattributed words render greyed + italic marked `[attributing…]` and serialize as `Speaker ?` — they never claim a numbered speaker until finalized.
- **Keys never reach the browser**: `rg "API_KEY" src/` → zero hits; the browser only ever holds the 60-second single-use temp token.

### What was verified in this sandbox vs. deferred to a real machine

The sandbox has **no physical microphone** (and no PulseAudio; Chrome's `--use-file-for-fake-audio-capture` fake device also failed to enumerate under the headless snap build). The live-session acceptance was therefore run with a dev-only input shim: **`?input=fixture`** paces `public/fixture.wav` (the same two-voice 16 kHz fixture) through the adapter in 50 ms frames — everything downstream of `startCapture` (token mint → real AssemblyAI WebSocket → parser → store → label map → serializer → UI) is the real live path. Verified in a headless-Chrome run against `npm run dev`:

- live speaker-labelled output appears (Speaker 1 / Speaker 2 across two TTS voices);
- PENDING visibly rendered (`[attributing…]`, greyed/italic) before finalization, then replaced by finalized labelled lines;
- store invariants held for the whole session (debug asserts: frozen deltas, length only grows);
- Stop terminates cleanly and retains the transcript.

**Deferred to a real machine (user checklist):** clicking Record with an actual microphone and 2+ human speakers — i.e. `getUserMedia` permission prompt UX, the AudioWorklet downsampling path from a real 48 kHz device, and diarization convergence on real overlapping speech. The AudioWorklet DSP itself is unit-tested against the pure reference implementation.

## The proof of concept

The goal is a single HTML page with one record button. When recording starts, room audio is captured and streamed to a transcription service. As the service discovers distinct speakers, a pane appears in the UI for each one, showing that speaker's transcript as it arrives. A sidebar copilot sits alongside the panes, chat-style, with a one-click "What are your thoughts?" prompt that reacts to the latest proposal on the table, and a free-form input for anything else. Both the panes and the copilot are driven by the same rolling transcript, so the copilot always has full context of the conversation so far.

## High-level design

- **Audio capture**: `getUserMedia` to an `AudioWorklet` to 16 kHz Int16 pulse-code modulation frames, streamed over a WebSocket to the transcription vendor. Authentication uses short-lived temporary tokens minted by a roughly 10-line token server, so no API key ever ships to the browser.
- **Transcription**: AssemblyAI Universal-3.5 Pro streaming, the chosen starting vendor (see "Why AssemblyAI Universal-3.5 Pro" below). It sits behind a thin vendor adapter interface so Soniox or Speechmatics can be swapped in within about a day for a bake-off.
- **Transcript model**: append-only. Diarization corrections and finalized text arrive as appended deltas, never as mutations of earlier transcript. This keeps the Claude prompt cache prefix stable and cheap.
- **Speaker panes**: keyed by mutable speaker identifiers. Streaming diarization labels are estimates that converge over time, so the UI has to support merging and relabeling panes rather than hard-committing a speaker on the first token.
- **Copilot sidebar**: Claude API, with a frozen system prompt first and the rolling transcript appended after it. Prompt caching via `cache_control` means repeated turns re-read the transcript at roughly 10 percent of normal input price. The full transcript stays in context - about two hours of conversation is roughly 50,000 to 100,000 tokens - so no retrieval-augmented generation is needed for a single meeting.
- **Optional second pass**: a cheap batch re-transcription (for example Voxtral Mini Transcribe V2 at $0.003 per minute, or gpt-4o-transcribe-diarize at $0.006 per minute) can repair diarization after the fact.

## Why AssemblyAI Universal-3.5 Pro

- Streaming diarization with per-word speaker labels, including a PENDING label pattern while the model is still unsure. This has been in beta since March 2026 and was the make-or-break filter - most vendors fail it outright.
- Mid-sentence code-switching across 18 languages in a single stream.
- $50 in free credits, then roughly $0.57 per hour, billed by socket duration.

Runner-up bake-off candidates are kept behind the adapter for future comparison:

| Vendor | Diarization | Language support | Cost | Caveats |
|---|---|---|---|---|
| AssemblyAI Universal-3.5 Pro (chosen) | Per-word speaker labels, PENDING state while unsure | 18 languages, mid-sentence code-switching | ~$0.57/hour after $50 free credit | Beta since March 2026 |
| Soniox stt-rt-v5 | Per-token speaker and language labels, up to 15 speakers | 60+ languages | ~$0.12/hour all-in | No free tier since October 2025; very small company |
| Speechmatics | No speaker cap | Code-switching only within fixed bilingual packs | 50 free hours/month | Default `max_delay` of 4 seconds must be lowered to about 1 second for live use |

## Research findings (condensed)

**Solved, adopt don't build**: browser audio capture pipeline; streaming speech-to-text with word-level timestamps; Claude prompt caching for a growing transcript.

**Disqualified vendors and why**:
- ElevenLabs Scribe v2 Realtime - no realtime diarization; the vendor's own frequently-asked-questions page says it is not a priority. Its batch diarization handles 32 to 48 speakers and survives only as an optional repair pass.
- Gladia Live - no live diarization.
- Google Chirp 3 - diarization is batch-only, and streaming is gRPC-only.
- Deepgram Flux - incompatible with diarization.
- Web Speech API - no diarization and single-language only.

**Local / open-source alternatives** noted but not chosen for the proof of concept:
- WhisperLiveKit (bundled proof of concept, 4-speaker cap, needs a GPU)
- NVIDIA Streaming Sortformer v2.1 with multitalker-parakeet-streaming
- pyannoteAI Live-1 (generally available July 2026, 8 speakers, sub-300 millisecond latency, diarization only)

**The bottleneck**: single-channel real-time speaker attribution. Labels are mutable estimates that converge over time, not fixed facts assigned once - the entire UI design flows from accepting that.

**Explicit non-goals**:
- Cross-session speaker identity. Voiceprint matching across meetings is legally radioactive given biometric-privacy class actions and the retirement of Azure and AWS voice identification products, so labels are scoped within a single session only.
- Overlapping-speech handling beyond tolerating it live and repairing it in the optional batch pass.

**If remote-call audio ever enters scope**: two-stream capture, with `getDisplayMedia` tab audio using `echoCancellation: false` plus `getUserMedia` microphone audio using `echoCancellation: true`. Tab audio capture is Chrome-only.
