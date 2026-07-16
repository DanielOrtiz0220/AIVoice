# AIVoice — Glossary & Shared Context

Working vocabulary for the codebase. The pinned TypeScript contracts live in
`src/vendor/types.ts` and `src/transcript/*`; this file explains the terms.

## Turn

A vendor-scoped utterance unit. Streaming vendors (AssemblyAI v3) emit a
`Turn` message repeatedly for the same `turnId` while the utterance is in
flight (partials replace each other per `turnId`) and once more when it is
final. A turn carries per-word timing, text and speaker attribution.

## Delta

An entry in the append-only transcript log (`TranscriptDelta`). Three kinds:

- `turn-final` — a finalized turn: speaker, text, words.
- `speaker-correction` — a later re-attribution of an existing turn to a
  different speaker. It is a NEW delta; the original `turn-final` is never
  edited.
- `text-correction` — (stretch, batch repair) a later text fix for an
  existing turn, origin-tagged `batch-repair`.

Deltas get a monotonically increasing `seq` and a wall-clock `at` on append,
are deep-frozen, and are never spliced, reordered or deleted. Consumers fold
the log; they never mutate it. Restart = construct a NEW store
(`createTranscriptStore()`), never reset in place.

## PENDING attribution

Streaming diarization labels are estimates that converge over time. While the
vendor is still unsure, words carry `attribution: 'PENDING'` (with
`speakerId: null` when there is no estimate at all). PENDING text renders in
the shared "attributing…" tail strip (greyed, italic), never inside a speaker
pane, and serializes as `Speaker ?` in prompts. When the vendor commits, the
words become `FINALIZED` — creating the speaker's pane at that moment if it
did not exist.

## Label overlay

`SpeakerLabelMap` maps vendor speaker ids to display labels ("Speaker 1",
"Alice"). It is a pure overlay: renames, merges and relabels change how ids
RESOLVE at render/serialize time and never touch the transcript store.

- `rename(id, label)` — user gives a speaker a name.
- `merge(from, into)` — two ids are the same person; `from` resolves to
  `into` from now on. Used for manual merges and vendor `speaker-merge`
  identity events.
- `relabel(from, to)` — the vendor retired id `from` in favor of `to`; the
  pane identity (including any manual rename) survives on `to`.

## Identity events vs. store deltas

Vendor `speaker-merge` / `speaker-relabel` `TranscriptEvent`s are IDENTITY
events: session wiring maps them to label-map overlay operations and they
never append store deltas. Word-level re-attribution is different — it is a
`speaker-correction` event AND a store delta. AssemblyAI has no native merge
message, so its adapter synthesizes `speaker-merge` when it observes
wholesale re-attribution of one speaker's words to another.

## Serialization (prompt view)

`serializeForPrompt(deltas, labels)` folds the log into `Speaker 2: …` lines
in original turn order. It is deterministic and append-stable: appending
turns with unchanged labels leaves prior output as a byte-identical prefix
(this protects Anthropic `cache_control` prompt caching). Corrections and
renames may rewrite lines from the divergence point onward — accepted and
documented — but lines are never reordered or deleted.
