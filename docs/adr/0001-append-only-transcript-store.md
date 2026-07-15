# ADR 0001 — Append-only transcript store

Status: accepted (2026-07-15)

## Context

Streaming diarization labels are estimates that converge over time: the
vendor re-attributes words to different speakers after the fact, and a batch
repair pass (stretch) can correct both speakers and text long after a turn
was rendered. Meanwhile the copilot keeps the entire transcript in the Claude
prompt and relies on Anthropic `cache_control` prompt caching, which only
pays off if the previously sent prompt prefix stays byte-stable.

## Decision

The transcript is an append-only log of `TranscriptDelta` entries
(`src/transcript/store.ts`):

- `append()` is the ONLY mutation. It assigns a monotonic `seq` and a
  wall-clock `at`, deep-freezes the delta, and notifies subscribers.
- Corrections (`speaker-correction`, `text-correction`) are NEW deltas that
  reference the original `turnId`; earlier deltas are never edited, spliced,
  reordered or deleted.
- There is no `reset()`. Restarting a session constructs a NEW store (and
  label map) via the SessionProvider — required by persistence, which
  restores by passing saved deltas to `createTranscriptStore(initialDeltas)`.
- Consumers (panes, serializer, export, copilot) FOLD the log into their own
  view; speaker display names come from the separate label-map overlay
  (ADR follows in `src/transcript/speakers.ts`), so label changes never
  rewrite history.

## Consequences

- The Claude prompt prefix is append-stable by construction; only a
  correction or rename rewrites lines, and only from the divergence point
  onward (accepted trade-off, documented in `CONTEXT.md`).
- Session export is trivial and lossless: serialize the deltas verbatim.
- Views must fold corrections at read time, which costs O(deltas) per fold —
  fine at PoC scale (a 2-hour meeting is thousands of deltas, not millions).
- Debug invariants are cheap: deltas are frozen and the log length only
  grows.
