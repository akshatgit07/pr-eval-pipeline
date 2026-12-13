# CLAUDE.md — Automated PR-to-User-Simulation Eval Pipeline

## Project Overview

This repository implements an automated, error-driven evaluation pipeline for LLM agents, grounded in Hamel Husain & Shreya Shankar's *Evals for AI Engineers* and built with Factory and Vercel (AI Gateway, Previews, Board).

Whenever a Pull Request updates the target LLM agent (system prompts, tools, or knowledge base), this pipeline:

1. Extracts the PR diff and target Vercel Preview URL.
2. Uses web research + a Combinatorial Dimensions Matrix (Goal × Persona/Emotion × Conversational Friction × Competitor Trap) to generate realistic multi-turn user simulation scenarios — avoiding static, hand-written test prompts.
3. Dispatches each scenario as a trackable task on Vercel Board (`vercel board tasks`).
4. Runs multi-turn user simulations against the Vercel Preview deployment via Vercel AI Gateway, logging full execution traces (messages, tool calls, latency, retrieved context).
5. Evaluates traces in two tiers: deterministic code assertions (app/infra health) and a read-only Factory Judge Droid (binary PASS/FAIL + failure taxonomy).
6. Posts an Evidence Table to the PR and blocks merge until a human reviews any failure or calibrates ambiguous edge cases.

## Architecture & Directory Structure

- `app/` — Target LLM application (customer support agent + `policy.md` knowledge base) deployed on Vercel. `POST /api/chat` returns `{ reply, tool_calls, retrieved_context }`.
- `evals/runner.ts` — Orchestrator: reads the PR diff, generates scenarios, creates Board tasks, runs simulations, judges, writes traces, posts the Evidence Table.
- `evals/scenarios.ts` — Combinatorial Dimensions Matrix (pairwise coverage) + LLM expansion grounded in the diff and web research.
- `evals/simulate.ts` — Multi-turn (3–6 turn) synthetic user loop against the Preview URL.
- `evals/assertions.ts` — Tier 1 deterministic code checks (HTTP status, latency threshold, tool call schemas, forbidden phrases).
- `evals/judge.ts` — Tier 2 binary judge (`droid exec` with the `eval-judge` droid; AI Gateway fallback using the same prompt).
- `evals/board.ts` — Thin wrapper over `vercel board` (falls back to a local log if Board is unavailable).
- `evals/report.ts` — Evidence Table markdown + PR comment.
- `evals/traces/` — Saved multi-turn traces (user, assistant, tool_calls, latency_ms, verdict).
- `dashboard/` — Signed-out static Vercel site: run status, trace transcripts, failure taxonomy tags, human axial-labeling controls.
- `.factory/skills/sim-scenarios/SKILL.md` — Factory Skill: researches real-world edge cases on the web and proposes personas from PR diffs.
- `.factory/droids/eval-judge.md` — Read-only Custom Droid acting as binary PASS/FAIL LLM-as-a-Judge, calibrated against `app/policy.md`.

## Core Evaluation Principles (Evals for AI Engineers)

1. **No Likert / 1–5 vibes scores.** Every judge verdict is strictly `PASS` or `FAIL`, tied to an explicit failure mode from `FAILURE_MODES` in `evals/types.ts` (Policy Hallucination, Cross-Policy Contamination, Premature Tool Call, Context Loss, …).
2. **Separate agent vs. application failures.** Tier 1 assertions run before Tier 2. A trace that fails Tier 1 is labeled `APP_FAILURE` and is never sent to the judge.
3. **Never rely on static prompts.** Scenarios are generated per PR from the diff + web-researched edge cases + orthogonal behavioral dimensions.
4. **Multi-turn over single-turn.** Simulations run 3–6 turns; the synthetic user pushes back, drips information, or cites competitor policies.
5. **Human-in-the-loop gate.** Agents never auto-merge. Any FAIL or low-confidence verdict keeps the `evals/human-review` check red until a human applies the `evals-approved` label after reviewing in the dashboard.

## Tech Stack & Commands

- Runtime: Node.js ≥ 22 / TypeScript (ESM), AI SDK 7 (`instructions`, `Output.object`, `isStepCount`).
- Model routing: Vercel AI Gateway with plain `"provider/model"` strings. Auth via `AI_GATEWAY_API_KEY` or Vercel OIDC (`vercel env pull`). Never hardcode keys.
- Task tracking: Vercel Board — requires **Vercel CLI ≥ 69** (`npm i -g vercel@latest`). In CI, set `BOARD_TOKEN` or use GitHub OIDC.
- Factory: `droid` CLI (`brew install --cask droid`); headless needs `FACTORY_API_KEY`. Route Droid through AI Gateway with `npx vercel@latest ai-gateway setup --agent droid`.

### Common Commands

- Create Board channel: `vercel board channels create pr-evals`
- Run the eval pipeline: `npx tsx evals/runner.ts --preview-url <URL> --pr <NUMBER>`
  - Useful flags: `--scenarios 6`, `--no-board`, `--no-comment`, `--judge gateway|droid`
- Run deterministic assertions over saved traces: `npx tsx evals/assertions.ts`
- Deploy target app: `cd app && vercel deploy`
- Deploy dashboard (signed-out public): `vercel deploy dashboard --prod` (disable Deployment Protection for the dashboard project)

### Environment variables

| Var | Purpose |
| --- | --- |
| `AI_GATEWAY_API_KEY` | AI Gateway auth (or OIDC) |
| `SIM_MODEL`, `JUDGE_MODEL`, `AGENT_MODEL` | Gateway model ids (defaults in `evals/config.ts` / `app/api/chat.ts`) |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | Reach protected Preview deployments |
| `BOARD_TOKEN` | Board auth in CI |
| `FACTORY_API_KEY` | Headless `droid exec` |
| `GITHUB_TOKEN` | `gh pr diff` / `gh pr comment` |

## Coding & Safety Standards

- Keep credentials and tokens out of source, traces, screenshots, and public deployments. `evals/traces.ts` redacts token-shaped strings before writing.
- The Trace Viewer dashboard must be accessible signed out for demo verification; it contains only redacted traces.
- Keep `.factory/droids/eval-judge.md` strictly read-only (`tools: ["Read", "Grep"]`); the judge must never edit application code or policy files.
