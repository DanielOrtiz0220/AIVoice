# Two-Stream Capture — Manual Chrome Checklist (AIV-25 stretch, Task 24)

The two-stream path cannot be automated here: the sandbox has no microphone
and headless Chrome cannot drive the `getDisplayMedia` tab picker
interactively. Unit coverage lives in `src/capture/two-stream.test.ts`,
`src/transcript/chronology.test.ts` and
`src/session/__tests__/two-stream.e2e.test.tsx` (mocked media/adapters); this
checklist verifies the real Chrome flow.

## Prerequisites

- **Chrome** (tab-audio sharing is Chrome-only; the toggle is labeled so).
- A working microphone, and a second tab producing speech (e.g. a YouTube
  interview, or a Meet/Zoom call running in a browser tab).
- `npm run dev` + the token server (`npm run server`) with a valid
  `ASSEMBLYAI_API_KEY`; open `http://localhost:5173/?source=live`.
- Serve over `localhost` or HTTPS (`getDisplayMedia` requires a secure
  context).

## 1. Toggle behavior

- [ ] The **Capture remote call** toggle (with the `Chrome` chip) is visible
      in the topbar next to the record cluster, enabled while idle.
- [ ] Start a session → the toggle is **disabled** while
      connecting/recording; flipping it is impossible mid-session.
- [ ] Stop → the toggle is enabled again; its value is only read at Start.

## 2. Happy path: mic + tab

- [ ] Enable the toggle, click **Start recording**. Chrome's share picker
      opens. Pick the audio-producing **tab** and check **"Also share tab
      audio"**.
- [ ] The session enters *Recording*. Speak into the mic while the tab plays
      speech.
- [ ] Panes appear for BOTH sources: your voice pane(s) carry a **Mic**
      badge, the tab speaker pane(s) a **Tab** badge (pane header, next to
      the rename hint).
- [ ] Speaker numbering never collides: a mic speaker and a tab speaker are
      always separate panes with separate labels (ids are prefixed
      `mic:speaker_A` / `tab:speaker_A` internally).
- [ ] Turn order is chronological across sources: alternate speaking with
      the tab audio and confirm the transcript interleaves in the order
      things were actually said (wallclock-offset word timestamps), not in
      socket-arrival order.
- [ ] The video track is dropped immediately: Chrome's sharing indicator
      shows audio being captured; no video preview appears anywhere.

## 3. Failure paths (fail-soft, mic never dies)

- [ ] **Picker denied**: enable the toggle, Start, click *Cancel* in the
      picker → the session records **mic-only** and a dismissible notice
      ("Tab capture was declined…") appears bottom-center. Dismiss works.
- [ ] **No tab audio**: pick a tab but leave "Also share tab audio"
      unchecked (or share a window) → mic-only + notice pointing at the
      checkbox.
- [ ] **Share ends mid-session**: during a two-stream session, click
      Chrome's **Stop sharing** bar → the tab stream ends, a notice appears
      ("Tab sharing ended…"), and the mic stream KEEPS transcribing.
- [ ] The lifecycle pill stays *Recording* through all tab failures; only
      Stop ends the session.

## 4. Repair pass stays mic-only

- [ ] Run a two-stream session ≥ 5 s with mic speech, Stop → the batch
      repair notice reflects corrections to **mic** turns only; tab turns
      are never rewritten by the repair pass (the session buffer tees mic
      frames only).

## 5. Copilot uses both sources

- [ ] During/after a two-stream session, ask the copilot something answerable
      only from the TAB audio, and something only from your MIC speech → the
      answers draw on both, in correct chronological order.

## 6. Export includes source tags

- [ ] Download the Markdown transcript → section headers carry ` · Mic` /
      ` · Tab` tags and the body is in merged chronological order.
- [ ] Export the session JSON → turn-final deltas carry `"source": "mic" |
      "tab"`; re-import restores the badges and the merged order.

## 7. Single-stream regression

- [ ] Toggle OFF → Start: exactly one AssemblyAI socket (network tab shows
      one `streaming.assemblyai.com` WS), no badges, no source stamps in the
      export — byte-identical to pre-Task-24 behavior.
