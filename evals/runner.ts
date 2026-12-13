/**
 * PR → user-simulation eval orchestrator.
 *
 *   npx tsx evals/runner.ts --preview-url <URL> --pr <NUMBER> [--scenarios 6] [--seed N]
 *                           [--judge droid|gateway] [--no-board] [--no-comment] [--base origin/main]
 *
 * Exit codes: 0 = all PASS, 1 = something needs a human (FAIL / NEEDS_HUMAN / APP_FAILURE), 2 = usage/setup error.
 */
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { BOARD_CHANNEL, DASHBOARD_DATA, TRACES_DIR } from './config.ts';
import { Board } from './board.ts';
import { generateScenarios, researchEdgeCases } from './scenarios.ts';
import { simulate } from './simulate.ts';
import { runAssertions, tier1Passed } from './assertions.ts';
import { judge, resolveBackend } from './judge.ts';
import { evidenceTable, postToPr } from './report.ts';
import type { Scenario, Trace } from './types.ts';
import { parseArgs, run, writeJson } from './util.ts';

const args = parseArgs(process.argv.slice(2));
const previewUrl = typeof args['preview-url'] === 'string' ? args['preview-url'] : process.env.PREVIEW_URL;
const pr = typeof args.pr === 'string' ? Number(args.pr) : null;
const count = Number(args.scenarios ?? 6);
const seed = Number(args.seed ?? pr ?? Date.now());
const concurrency = Number(args.concurrency ?? 3);

if (!previewUrl) {
  console.error('usage: npx tsx evals/runner.ts --preview-url <URL> --pr <NUMBER>');
  process.exit(2);
}

/** Only agent-relevant files (prompts, tools, knowledge base) drive scenario generation. */
async function getDiff(): Promise<string> {
  try {
    if (pr) return (await run('gh', ['pr', 'diff', String(pr)])).stdout;
    const base = typeof args.base === 'string' ? args.base : 'origin/main';
    return (await run('git', ['diff', `${base}...HEAD`, '--', 'app/'])).stdout;
  } catch (err) {
    console.warn(`[runner] could not read diff (${(err as Error).message.split('\n')[0]}); running baseline scenarios`);
    return '';
  }
}

async function pool<T, R>(items: T[], n: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

const runId = `${pr ? `pr${pr}` : 'local'}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`;
const board = new Board(BOARD_CHANNEL, !args['no-board']);
const backend = await resolveBackend(typeof args.judge === 'string' ? args.judge : undefined);

console.log(`▶ run ${runId}  preview=${previewUrl}  judge=${backend}`);
await board.init();

// 1. PR diff
const diff = await getDiff();
console.log(`① diff: ${diff.split('\n').length} lines`);

// 2. Web research + combinatorial dimensions → scenarios
const research = await researchEdgeCases(diff);
console.log(`② research: ${research.length} edge cases`);
const scenarios: Scenario[] = await generateScenarios({ diff, count, seed, research });
console.log(`   scenarios: ${scenarios.map((s) => s.id).join(', ')}`);
await board.post(`Eval run ${runId} started for ${pr ? `PR #${pr}` : 'local branch'} — ${scenarios.length} scenarios against ${previewUrl}`);

// 3–5. Per scenario: Board task → simulate → Tier 1 → Tier 2 → Board state
const traces = await pool(scenarios, concurrency, async (scenario) => {
  const taskId = await board.createTask(
    `[${runId}] ${scenario.title}\nGoal: ${scenario.goal}\nPersona: ${scenario.persona} (${scenario.emotion})\nFriction: ${scenario.friction}\nCompetitor trap: ${scenario.competitor_trap}`,
    { run: runId, scenario: scenario.id, ...(pr ? { pr: String(pr) } : {}) },
    `${runId}:${scenario.id}`,
  );
  const tracePath = path.join(TRACES_DIR, runId, `${scenario.id}.json`);
  const trace: Trace = {
    run_id: runId,
    pr,
    preview_url: previewUrl,
    scenario,
    board_task_id: taskId,
    started_at: new Date().toISOString(),
    turns: [],
    ended_reason: 'max_turns',
    tier1: [],
    tier2: null,
    status: 'APP_FAILURE',
  };

  try {
    const sim = await simulate(scenario, previewUrl);
    trace.turns = sim.turns;
    trace.ended_reason = sim.ended_reason;
  } catch (err) {
    trace.turns.push({ index: 0, user: scenario.opening_message, assistant: null, tool_calls: [], retrieved_context: [], latency_ms: 0, http_status: 0, error: `simulator: ${(err as Error).message}` });
    trace.ended_reason = 'app_error';
  }

  // Tier 1 first: infra failures never reach the judge.
  trace.tier1 = runAssertions(trace.turns);
  await writeJson(tracePath, trace);

  if (!tier1Passed(trace.tier1)) {
    trace.status = 'APP_FAILURE';
    const why = trace.tier1.filter((a) => !a.passed).map((a) => `${a.name}: ${a.detail}`).join('\n');
    await board.fail(taskId, `APP_FAILURE (Tier 1)\n${why}`, { verdict: 'APP_FAILURE' });
  } else {
    try {
      trace.tier2 = await judge(trace, tracePath, backend);
      trace.status = trace.tier2.confidence === 'low' ? 'NEEDS_HUMAN' : trace.tier2.verdict;
    } catch (err) {
      trace.status = 'NEEDS_HUMAN';
      console.warn(`[judge] ${scenario.id}: ${(err as Error).message}`);
    }
    const summary = trace.tier2
      ? `${trace.tier2.verdict}${trace.tier2.failure_mode ? ` · ${trace.tier2.failure_mode}` : ''} (${trace.tier2.confidence})\n${trace.tier2.rationale}`
      : 'judge error';
    const labels = { verdict: trace.status, ...(trace.tier2?.failure_mode ? { failure_mode: trace.tier2.failure_mode } : {}) };
    if (trace.status === 'PASS') await board.complete(taskId, summary, labels);
    else await board.blockForHuman(taskId, `Needs human review: ${summary}`, labels);
  }

  await writeJson(tracePath, trace);
  console.log(`   ${trace.status.padEnd(11)} ${scenario.id}`);
  return trace;
});

// 6. Dashboard data + Evidence Table
await writeJson(path.join(DASHBOARD_DATA, `${runId}.json`), { run_id: runId, pr, preview_url: previewUrl, created_at: new Date().toISOString(), traces });
const index = (await readdir(DASHBOARD_DATA)).filter((f) => f.endsWith('.json') && f !== 'index.json' && f !== 'sample.json').map((f) => f.replace(/\.json$/, '')).sort().reverse();
await writeJson(path.join(DASHBOARD_DATA, 'index.json'), { runs: index });

const table = evidenceTable(traces, { runId, previewUrl, dashboardUrl: process.env.DASHBOARD_URL });
await writeJson(path.join(TRACES_DIR, runId, 'summary.json'), { runId, statuses: traces.map((t) => ({ id: t.scenario.id, status: t.status })) });
console.log('\n' + table);
if (pr && !args['no-comment']) {
  await postToPr(pr, table).catch((e) => console.warn(`[report] could not comment on PR: ${(e as Error).message}`));
}
const needsHuman = traces.filter((t) => t.status !== 'PASS').length;
await board.post(`Eval run ${runId} finished: ${traces.length - needsHuman}/${traces.length} PASS${needsHuman ? ` — ${needsHuman} blocked for human review` : ''}`);

// Human-in-the-loop gate: non-zero exit keeps the required check red until a human approves.
process.exit(needsHuman ? 1 : 0);
