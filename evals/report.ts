import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Trace } from './types.ts';
import { run } from './util.ts';
import { TRACES_DIR } from './config.ts';

const ICON: Record<Trace['status'], string> = { PASS: '✅', FAIL: '❌', APP_FAILURE: '🛠️', NEEDS_HUMAN: '🟡' };
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ').slice(0, 160);

export function evidenceTable(traces: Trace[], opts: { runId: string; previewUrl: string; dashboardUrl?: string }) {
  const counts = traces.reduce<Record<string, number>>((a, t) => ((a[t.status] = (a[t.status] ?? 0) + 1), a), {});
  const blocked = traces.some((t) => t.status !== 'PASS');
  const lines = [
    `## 🧪 User-simulation evals — \`${opts.runId}\``,
    '',
    `Preview: ${opts.previewUrl}${opts.dashboardUrl ? ` · [Trace dashboard](${opts.dashboardUrl}?run=${opts.runId})` : ''}`,
    '',
    `**${counts.PASS ?? 0} pass · ${counts.FAIL ?? 0} fail · ${counts.NEEDS_HUMAN ?? 0} needs human · ${counts.APP_FAILURE ?? 0} app failure** (of ${traces.length})`,
    '',
    '| | Scenario | Dimensions | Turns | Tier 1 | Failure mode | Evidence | Board |',
    '|---|---|---|---|---|---|---|---|',
    ...traces.map((t) => {
      const t1 = t.tier1.every((a) => a.passed) ? 'ok' : t.tier1.filter((a) => !a.passed).map((a) => a.name).join(', ');
      const ev = t.tier2 ? `T${t.tier2.evidence_turn ?? '?'}: “${cell(t.tier2.evidence_quote)}”` : cell(t.tier1.find((a) => !a.passed)?.detail ?? '');
      const dims = `${t.scenario.persona} / ${t.scenario.friction} / ${t.scenario.competitor_trap}`;
      return `| ${ICON[t.status]} ${t.status} | ${cell(t.scenario.title)} | ${cell(dims)} | ${t.turns.length} | ${cell(t1)} | ${t.tier2?.failure_mode ?? '—'} | ${ev} | ${t.board_task_id ?? '—'} |`;
    }),
    '',
    blocked
      ? '> ⛔ **Merge blocked.** A human must inspect every ❌/🟡/🛠️ row in the dashboard, apply axial error labels, then add the `evals-approved` label to this PR.'
      : '> ✅ All scenarios passed. A human still merges — agents never auto-merge.',
    '',
    '<sub>Tier 1 = deterministic code assertions (run first). Tier 2 = read-only `eval-judge` droid, binary PASS/FAIL only.</sub>',
  ];
  return lines.join('\n');
}

export async function postToPr(pr: number, body: string) {
  const file = path.join(TRACES_DIR, `pr-${pr}-comment.md`);
  await writeFile(file, body);
  // One comment per run (not --edit-last, which could overwrite an unrelated human comment).
  await run('gh', ['pr', 'comment', String(pr), '--body-file', file]);
}
