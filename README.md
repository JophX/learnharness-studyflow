# LearnHarness: StudyFlow edition

**A study app where AI agents plan and teach university courses, connected to my own study planner, with every model call metered against a spend ledger.**

This repository is a GitHub fork of [amosblomqvist/learnharness](https://github.com/amosblomqvist/learnharness) (AGPL-3.0), an agent harness for learning written by Amos Blomqvist. I forked it at upstream `v0.5.0` (commit `713377f3`, 4 Nov 2026) and built it into the place where I study my university courses. Upstream's own README is kept in [`docs/UPSTREAM_README.md`](docs/UPSTREAM_README.md).

| | |
|---|---|
| Upstream base | `v0.5.0`: 1,013 commits by Amos Blomqvist and contributors |
| My changes | 778 commits, 5 to 13 Nov 2026, published here as one squashed commit on top of upstream `v0.5.0` |
| Size of my changes | about 67,000 lines of TypeScript in 656 app files, and about 33,000 lines in 360 test files |
| Stack | TypeScript, Next.js 16, React 19, Node.js, `node:test`; Python sidecar for local speech |


## What I added

1. **Course setup with a knowledge probe.** One button turns a course folder into a plan, as a resumable pipeline in [`src/server/course-setup/`](src/server/course-setup/index.ts). Its phases are: gather the material, build a skill map and an exam bank, run a short *course check* (an adaptive probe over the skill map that finds what the learner already knows), write a plan fitted to that check, then preview. Nothing is written before the learner says yes. Every stage stores its result, so a stage that has finished never runs twice and a crashed stage restarts from its own start.
2. **A planner/teacher split.** A strong model prepares a *runbook* for each lesson before the lesson starts ([`src/server/lesson-plan/`](src/server/lesson-plan/index.ts)): where this learner will find it hard, each step, and what good and poor answers look like. A cheaper model then teaches from the runbook turn by turn. A runbook is cached by an input key, so an unchanged lesson costs no model call. A failed shape check is repaired by patching only the flagged fields, never by regenerating the whole plan, and there are at most two repairs, followed by a backoff.
3. **Two-way sync with StudyFlow**, my Google Apps Script planner (a separate repository). StudyFlow owns the calendar and the plan, and this app owns the teaching state. Every action and every piece of shared state is declared in a relay registry ([`studyflow-relay.ts`](src/server/studyflow-relay.ts)). A guard test fails as soon as an action exists that nobody has decided about.
4. **A durable outbox for writes to a slow remote** ([`studyflow-outbox.ts`](src/server/studyflow-outbox.ts)). StudyFlow takes about 3 s per call and sometimes fails, so the outbox is built like this:
   - Each item's id is its intent, so a duplicate changes nothing (idempotency).
   - Items are ordered within a group, and a failing item holds only its own group (no head-of-line blocking).
   - A refusal is retried a few times. A network failure is retried with per-item backoff. When retries run out, the item goes to a dead-letter list that the user sees.
   - An attempt whose answer never arrived is marked *uncertain* and checked before it is resent.
5. **A spend guard on every model call.** All calls pass through one choke point, [`src/agent/call-guard.ts`](src/agent/call-guard.ts). It works like the pre-trade risk limits in a trading system:
   - It never resends a call that stopped on the output limit.
   - It caps each call's wall time.
   - It gives each background run a weighted cost budget (input, cache and output tokens priced against each other), which persists across restarts.
   - It enforces a global spend ceiling over a rolling hour and a rolling day. The ceiling is read from an append-only usage ledger, so a restart cannot reset it.

   The learner's own chat turn is never refused: it only records a warning. All the limits were set from measured usage, as documented in [`token-guard.ts`](src/core/token-guard.ts).
6. **Local voice.** Dictation runs on faster-whisper, and the course's own terms are passed to it as vocabulary. Read-aloud runs on Piper. Both run offline in a Python sidecar on `127.0.0.1` ([`src/server/voice.ts`](src/server/voice.ts), [`scripts/voice_server.py`](scripts/voice_server.py)).
7. **Build-and-swap deploys on a memory-constrained machine** ([`scripts/build-swap.mjs`](scripts/build-swap.mjs)). The new build compiles into a staging folder while the live server keeps serving the old one, under a commit-charge guard. Only after a successful build are the servers swapped, health-checked and warmed up. If anything fails, the old build is restored automatically, and an exit code says what happened.

```mermaid
flowchart LR
  UI["Next.js UI (React 19)"] --> API["API routes"]
  API --> AG["Agent runtime: planner, teacher, prober"]
  AG --> CG["Call guard: run budgets, rolling hour/day ceiling"]
  CG --> LLM["Model providers (Claude Code CLI or API)"]
  CG --> LED[("Usage ledger, append-only JSONL")]
  API --> SETUP["Course setup pipeline (resumable stages)"]
  SETUP --> AG
  API --> BR["StudyFlow bridge: relay registry"]
  BR --> OB[("Durable outbox: idempotent, per-group order, dead-letter")]
  OB --> SF["StudyFlow (Apps Script web app)"]
  SF --> CAL["Google Calendar"]
  BR -. "reads, refreshed on data epoch" .-> SF
  API --> VOICE["Local voice sidecar: faster-whisper, Piper"]
```

## Problems worth talking about

- **Runaway cost.** One plan turn wrote 64,000 output tokens, hit the limit and was sent again. A course plan once sent the same problem back to ten modules three times (97 calls). Neither event was visible at the time. The call guard and the ledger turn this into a rule that the code enforces, with numbers taken from real usage rather than guesses.
- **Two apps, one truth.** A course renamed in only one of the two apps had already caused drift. The fix was structural: one owner per kind of state, an exhaustive registry and a test that enforces it. The fix was not "remember to sync".
- **At-least-once delivery without double effects.** Retrying a write that may already have landed is the classic messaging problem. Here it is solved with intent ids, a log of completed ids and the *uncertain* state.
- **Silent failure.** A runbook cut off by a time cap once left a lesson with no plan and no visible reason. Since then, every run ends either in a saved result or in a failure whose reason is logged and shown.

## Run it

Requirements: Node.js 24 or newer (upstream CI uses 26), npm, and a model provider (an installed Claude Code CLI, or an API key set in Settings). StudyFlow is optional. Without it the StudyFlow features stay hidden.

```bash
npm install
npm run dev              # http://localhost:3000
npm test                 # node:test suite; every test gets a throwaway data folder (scripts/test-safe.mjs)
npm run typecheck
node scripts/install-voices.mjs   # optional: local dictation and read-aloud (downloads models into data/voice)
```

## Scope and honest notes

- This is a fork. The agent harness, the knowledge graph, the Electron shell and most of the UI framework are upstream's work. My work is the list above, the StudyFlow integration and the tests that go with it. `git diff 713377f3 HEAD` shows exactly what I changed.
- I removed some things from this copy: tests that used my personal study data (my real course records and chats), my working notes and the design notes that the code comments refer to (`docs/*.md` paths in comments). Removing them did not change any product code. The runtime prompts in `src/agent/prompts/` are part of the product and are included.
- I have only run and tested it on Windows as a web app. I have not tried the desktop packaging (`desktop:dist`) on this fork.

## License and notice

AGPL-3.0, the same as upstream (see [`LICENSE`](LICENSE)). In line with AGPL-3.0 section 5(a), this README records that the work was modified: it is a fork of LearnHarness by Amos Blomqvist, modified by JophX between 5 and 13 Nov 2026.
