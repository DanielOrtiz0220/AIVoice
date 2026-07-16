# AIVoice — Manual Live-Mic Test Checklist (v1 PoC acceptance)

Scripted acceptance run for the live-microphone path with **2+ real people
speaking**. This is the one thing the sandbox cannot do: the automated
verification pass (2026-07-15) already proved every other behavior in
`?source=fixture`, `?source=replay`, and `?source=live&input=fixture`
(real AssemblyAI socket + real batch repair, fed by the bundled WAV).

Each item is tagged:

- **[auto-verified]** — already proven by this session's automated pass
  (317 unit/E2E tests green across 35 files, `npx tsc -b` clean, plus a
  real-browser walkthrough in all three sources; evidence screenshots in
  `/code/.generated_artifacts/images/aiv-task21-*.png`). You are re-confirming
  it works with *real mic audio*, not testing it for the first time.
- **[live-mic]** — can ONLY be verified on your machine with a real
  microphone and real speakers. These are the items this checklist exists for.

## Setup

```bash
cd AIVoice
npm install          # first time only
npm run dev          # Vite on :5173 + Hono API on :8787
```

- `.env` at the repo root must hold `ASSEMBLYAI_API_KEY`, `ANTHROPIC_API_KEY`,
  and `ELEVENLABS_API_KEY` (the last one enables the batch repair pass).
  Keys are read **server-side only** — step 12 verifies they never reach the
  browser.
- Open **http://localhost:5173/** in Chrome (default `?source=live`, mic input).
- Open **DevTools → Network** BEFORE starting and keep it open for the whole
  run (needed for steps 5 and 12). Check "Preserve log".
- Have **two or more people** ready to speak, ideally with distinct voices.
  One of them should be prepared to state an explicit proposal out loud, e.g.
  *"My proposal is that we move the launch to the first week of September."*

> Prerequisite sanity check (no mic needed): open
> `http://localhost:5173/?source=live&input=fixture`, press Start, and confirm
> two panes fill from the bundled WAV. That exercises the REAL AssemblyAI
> socket + token mint + batch repair without a microphone. If this works but
> the mic run doesn't, the problem is capture/permissions, not the pipeline.

## The run

Do the steps in order — later steps depend on the state left by earlier ones.

### 1. Start + mic permission — [live-mic]

Click **Start recording**. Grant mic permission when Chrome prompts.

**Expected:** status pill flips to *Recording*, timer starts counting,
record button pulses. If permission is denied, a visible error appears
("Microphone permission denied — allow mic access and try again.") and the
app stays usable — [auto-verified: error path unit-tested].

### 2. Panes converge per speaker — [live-mic]

Both people talk naturally for ≥60 seconds, taking turns and occasionally
overlapping.

**Expected:**
- Words first stream into the shared *attributing…* tail strip (grey/italic),
  then move into a per-speaker pane once attribution finalizes
  — [auto-verified: PENDING→FINALIZED convergence in fixture/replay].
- One pane per real speaker appears (*Speaker 1*, *Speaker 2*, …), created on
  each speaker's first finalized words.
- Panes auto-follow the newest text; the "SPEAKERS" counter shows
  *N discovered · live*.
- **Live-mic-specific check:** attribution is *stable* — each person's words
  consistently land in the same pane. Occasional early misattributions are
  acceptable (step 11's repair pass exists for this); constant flip-flopping
  is a failure.

### 3. Grounded auto-prompt on a real spoken proposal — [live-mic]

One speaker states a clear proposal ALOUD (see setup). Wait until it appears
finalized in their pane, then click the **"What are your thoughts?"** card in
the copilot sidebar.

**Expected:** the reply streams in, identifies THE proposal you just made
aloud (not a generic answer), quotes/references actual transcript lines with
speaker labels, and gives an assessment — [auto-verified: grounded assessment
of the fixture proposal, with verbatim transcript quotes]. If the proposal
was made in another language, the answer arrives in that language.

Optionally also type a freeform question ("Who proposed what?") — grounded
answers over the live transcript are [auto-verified].

### 4. Rename + merge — [live-mic answers, auto-verified mechanics]

- Click a pane's speaker name, type a real name (e.g. *Alice*), press Enter.
- If AssemblyAI over-split one person into two panes, use the pane's ⋮ menu →
  **MERGE INTO…** → target speaker. (If no over-split happened, merge any
  pane into another anyway to exercise the path; Undo afterwards if you want
  the labels clean.)

**Expected:** rename applies immediately everywhere (pane header, copilot
answers); merge collapses the pane into the target with an undoable toast
("X merged into Y" + Undo) — [auto-verified: rename, merge, undo toast].

### 5. Mid-recording download — [auto-verified; re-check with your labels]

While STILL recording, click **Download** in the topbar.

**Expected:** a `aivoice-transcript-<ISO>.md` file downloads with zero
network requests (watch DevTools — it's a client-side Blob). It contains the
conversation so far with the CURRENT labels: your renamed speaker appears,
merged speakers' text is under the merge target, no stale "Speaker 3"
— [auto-verified: post-rename+merge download contained "Alice" ×3, zero
"Speaker 3" occurrences].

### 6. Reload → Resume exact — [auto-verified; re-check on live data]

While still recording (or after stop — both work), **reload the page** (F5).

**Expected:** a "Resume previous session?" dialog reports the correct speaker
and update counts. Click **Resume**: the full transcript, your renamed
labels, merges, and copilot history are restored EXACTLY, in state
*Session ended* (stopped) — [auto-verified: Resume restored "Alex" label +
both panes + counts after a reload]. Note: the autosave throttle is 3 s, so
words spoken in the last ~3 s before a hard reload may be absent — that is
by design.

### 7. Reload → Discard empty — [auto-verified]

Reload again. This time click **Discard**.

**Expected:** app returns to a clean idle screen ("Ready to transcribe",
*no session*), and the `aivoice.session.v1` localStorage slot is removed
(DevTools → Application → Local Storage) — [auto-verified: slot === null
after Discard].

### 8. Fresh run → Stop retains everything — [live-mic]

Start a NEW recording, speak for ≥30 seconds with both people (this session
also feeds steps 9–11), rename a speaker, then click **Stop**.

**Expected:** transcript, panes, labels, and copilot history all remain
on-screen and interactive; header shows *N speakers · final transcript*;
copilot still answers questions about the (now frozen) transcript
— [auto-verified: stop retains DOM + copilot usable after stop].

### 9. Export → Import reproduces — [auto-verified]

- Click **Export** → saves `aivoice-session-<ISO>.json`
  (`schema: "aivoice.session", version: 1`).
- Reload, Discard the resume prompt (so you're importing into a clean app).
- Click **Import** and pick the exported file. (Importing over an existing
  session asks for confirmation first — [auto-verified in unit tests].)

**Expected:** the session is reproduced exactly — same panes, same renamed
labels, same merges, same copilot history — and the copilot answers grounded
questions over the imported transcript — [auto-verified: export→discard→
import round-trip reproduced labels/deltas; freeform question over the
imported session answered from its content].

### 10. Restart clears — [auto-verified]

With the imported/stopped session on screen, click **New session** and speak
a few words.

**Expected:** all previous panes vanish, speaker numbering restarts at
*Speaker 1*, copilot history is empty (fresh "Ask the copilot anything"
state), and nothing from the old session leaks into new copilot answers
— [auto-verified: restart produced fresh panes + empty copilot].

Stop this session when done (feeds step 11 if it had ≥5 s of audio).

### 11. Batch-repair notice after Stop — [live-mic result, auto-verified plumbing]

After any Stop with **≥5 seconds** of mic audio, wait a few seconds.

**Expected:** a toast appears with one of:
- *"Transcript refined: N speaker + M text correction(s) from the batch pass."*
  — corrections land as appended deltas; panes/copilot/export all reflect them,
  original lines are never mutated.
- *"Batch pass confirmed the live transcript — no corrections needed."*
  — [auto-verified: this exact notice after a real /api/repair round-trip
  through ElevenLabs Scribe v2].
- *"Batch repair unavailable: …"* — fail-soft; the live transcript is
  untouched (this is a pass for the fail-soft path, but check your
  `ELEVENLABS_API_KEY` if unexpected).

**Live-mic-specific check:** if step 2 produced a genuine misattribution,
verify the repair pass corrected it (the mislabeled line moved to the right
pane).

### 12. DevTools network clean — THROUGHOUT — [auto-verified; re-confirm]

Review the full Network log from the entire run.

**Expected — the browser talked to ONLY:**
- same-origin `/api/assemblyai-token`, `/api/claude`, `/api/repair`;
- ONE WebSocket to `wss://streaming.assemblyai.com/v3/ws?...` per recording
  session, authenticated with a **single-use temp token (60 s expiry)** in
  the query string — NOT your API key;
- same-origin static assets (Vite).

**Expected — NEVER present:** requests to `api.anthropic.com`,
`api.elevenlabs.io`, or any other vendor origin; any request containing
`ASSEMBLYAI_API_KEY` / `ANTHROPIC_API_KEY` / `ELEVENLABS_API_KEY` values or
`x-api-key` / `xi-api-key` headers. Spot-check the WS request and a couple of
`/api/*` requests' headers/payloads. Downloads/export/import/autosave must
show zero network activity — [auto-verified: `performance` resource log had
zero cross-origin entries across all three source modes].

## Results table

| # | Item | Tag | Pass/Fail | Notes |
|---|------|-----|-----------|-------|
| 1 | Start + mic permission | live-mic | | |
| 2 | Panes converge, stable attribution (2+ speakers) | live-mic | | |
| 3 | Grounded auto-prompt on spoken proposal | live-mic | | |
| 4 | Rename + merge (+ undo) | live-mic / auto | | |
| 5 | Mid-recording download reflects labels | auto-verified | | |
| 6 | Reload → Resume exact | auto-verified | | |
| 7 | Reload → Discard empty (slot cleared) | auto-verified | | |
| 8 | Stop retains transcript/panes/copilot | live-mic | | |
| 9 | Export → Import reproduces session | auto-verified | | |
| 10 | Restart clears everything | auto-verified | | |
| 11 | Batch-repair notice after stop (≥5 s audio) | live-mic / auto | | |
| 12 | Network clean throughout (WS + /api/* only, no keys) | auto-verified | | |

Run date: __________  Chrome version: __________  Speakers: __________

## Automated verification record (sandbox, 2026-07-15)

What the automated pass already proved, for reference:

- **Test suites:** `npm test` → 317 tests / 35 files, all green.
  `npx tsc -b` clean.
- **`?source=fixture&instant=1`:** 3 multilingual panes + tail strip;
  auto-prompt → real Claude (opus-4-8) grounded assessment quoting the
  fixture's proposal; rename → *Alice*; merge Speaker 3 → Alice with undo
  toast; mid-recording download reflected both; Stop froze the session;
  Export produced a valid `SessionDocumentV1` (labels + merges recorded).
- **`?source=replay`:** Start → 2 panes from the recorded trace; rename →
  *Alex*; reload → ResumePrompt (correct counts) → Resume exact; second
  reload → Discard → empty app + `aivoice.session.v1` removed; Import of the
  prior export reproduced the session; freeform grounded question answered
  from the imported transcript; model switch opus-4-8 → sonnet-5 (server log
  confirmed per-request model); restart cleared panes + copilot.
- **`?source=live&input=fixture`:** REAL AssemblyAI v3 socket (temp token
  minted via `/api/assemblyai-token`), 2 speakers diarized from the bundled
  WAV; Stop → REAL `/api/repair` (ElevenLabs Scribe v2) → *"Batch pass
  confirmed the live transcript — no corrections needed."*
- **Network:** `performance.getEntriesByType('resource')` showed **zero
  cross-origin requests** in every mode; only same-origin
  `/api/assemblyai-token`, `/api/claude`, `/api/repair`.

Evidence screenshots: `aiv-task21-*.png` under
`/code/.generated_artifacts/images/` (fixture panes, auto-prompt answer,
rename+merge toast, replay recording, resume prompt, resumed state,
discarded state, imported state, freeform copilot, model switch, live
AssemblyAI recording, repair notice).
