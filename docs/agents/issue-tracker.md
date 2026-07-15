# Issue tracker: Linear

Issues and PRDs for this repo live in Linear, in the **AIVoice4489** workspace.
Use the Linear MCP server tools (`mcp__linear__*` or similar, loadable via
ToolSearch) for all operations.

## Setup

The Linear MCP server is registered for this project (added via
`claude mcp add --transport http linear https://mcp.linear.app/mcp`). If its
tools are missing from a session, ask the user to authenticate via `/mcp`.

- **Workspace**: AIVoice4489 (URL slug `aivoice4489`).
- **Team**: AIVoice4489. Issue identifiers use the key prefix **AIV**
  (e.g. `AIV-3`). The MCP tools accept the team name; look up the team's UUID
  via `mcp__linear__list_teams` if an operation requires it.
- **Triage labels**: the five labels from `triage-labels.md` exist as
  workspace-level labels (created 2026-07-13), so they apply to every team in
  the workspace. No further first-use setup is needed. If they ever need to be
  recreated, the canonical name / color / description tuples are:
  - `needs-triage` / `#F2994A` / "Maintainer needs to evaluate this issue"
  - `needs-info` / `#F2C94C` / "Waiting on reporter for more information"
  - `ready-for-agent` / `#4CB782` / "Fully specified, ready for an AFK agent"
  - `ready-for-human` / `#4EA7FC` / "Requires human implementation"
  - `wontfix` / `#95A2B3` / "Will not be actioned"

Note: the MCP server is registered at local (per-project) scope, so this
project's OAuth session is pinned to AIVoice4489. If the tools ever return
issue identifiers with a prefix other than `AIV`, the session is
authenticated against a different workspace - re-authenticate via `/mcp`.

## Conventions

- **Create an issue**: create it in the repo's team, title + markdown body.
- **Read an issue**: fetch the issue by identifier including its comments and
  labels.
- **List issues**: list the team's issues, filtered by state and label as
  needed.
- **Comment on an issue**: add a comment with a markdown body.
- **Apply / remove labels**: update the issue's label set.
- **Close**: set the issue's state to **Done** (resolved) or **Canceled**
  (rejected / wontfix), with a closing comment.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(The repo lives at
github.com/DanielOrtiz0220/AIVoice, but issues stay in Linear; if external
PRs should ever be triaged as requests, flip this flag and describe the flow.)_

## When a skill says "publish to the issue tracker"

Create a Linear issue in the repo's team.

## When a skill says "fetch the relevant ticket"

Fetch that Linear issue with its comments.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a parent issue; tickets are its sub-issues.

- **Map**: one Linear issue labelled `wayfinder:map`, holding the Notes /
  Decisions-so-far / Fog body.
- **Child ticket**: a sub-issue of the map. Labels: `wayfinder:<type>`
  (`research` / `prototype` / `grilling` / `task`). Once claimed, assign it to
  the driving dev.
- **Blocking**: Linear's native "blocked by" issue relation. A ticket is
  unblocked when every blocker is Done or Canceled.
- **Frontier query**: list the map's open sub-issues, drop any with an open
  blocker or an assignee; first in map order wins.
- **Claim**: assign the issue to yourself - the session's first write.
- **Resolve**: comment the answer, mark the issue Done, then append a context
  pointer to the map's Decisions-so-far.
