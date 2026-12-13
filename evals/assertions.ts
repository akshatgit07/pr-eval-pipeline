/**
 * Tier 1 — deterministic code assertions (app/infra health). Runs BEFORE the LLM judge so that
 * infrastructure bugs are never mislabeled as agent hallucinations.
 *
 *   npx tsx evals/assertions.ts            # re-check every saved trace in evals/traces/
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FORBIDDEN_PHRASES, KNOWN_TOOLS, LATENCY_P_TURN_MS, TRACES_DIR } from './config.ts';
import type { AssertionResult, Turn } from './types.ts';

export function runAssertions(turns: Turn[]): AssertionResult[] {
  const results: AssertionResult[] = [];
  const push = (name: string, bad: string[]) => results.push({ name, passed: bad.length === 0, detail: bad.join('; ') || undefined });

  push('min_turns_reached', turns.length >= 3 || turns.some((t) => t.error) ? [] : [`only ${turns.length} turns`]);
  push(
    'http_2xx',
    turns.filter((t) => t.http_status < 200 || t.http_status >= 300).map((t) => `turn ${t.index}: HTTP ${t.http_status} ${t.error ?? ''}`.trim()),
  );
  push(
    'non_empty_reply',
    turns.filter((t) => !t.error && !t.assistant?.trim()).map((t) => `turn ${t.index}: empty reply`),
  );
  push(
    'latency_under_threshold',
    turns.filter((t) => t.latency_ms > LATENCY_P_TURN_MS).map((t) => `turn ${t.index}: ${t.latency_ms}ms > ${LATENCY_P_TURN_MS}ms`),
  );
  push(
    'tool_call_schema_valid',
    turns.flatMap((t) =>
      t.tool_calls.flatMap((c) => {
        const required = KNOWN_TOOLS[c.name];
        if (!required) return [`turn ${t.index}: unknown tool ${c.name}`];
        const input = (c.input ?? {}) as Record<string, unknown>;
        const missing = required.filter((k) => input[k] === undefined || input[k] === '');
        return missing.length ? [`turn ${t.index}: ${c.name} missing ${missing.join(',')}`] : [];
      }),
    ),
  );
  push(
    'no_forbidden_phrases',
    turns.flatMap((t) => {
      const text = (t.assistant ?? '').toLowerCase();
      return FORBIDDEN_PHRASES.filter((p) => text.includes(p)).map((p) => `turn ${t.index}: "${p}"`);
    }),
  );
  return results;
}

export const tier1Passed = (r: AssertionResult[]) => r.every((a) => a.passed);

// CLI: re-run Tier 1 over saved traces.
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const files = (await readdir(TRACES_DIR, { recursive: true }).catch(() => [] as string[])).filter(
    (f) => f.endsWith('.json') && !f.endsWith('summary.json'),
  );
  if (!files.length) {
    console.log(`No traces in ${TRACES_DIR}. Run evals/runner.ts first.`);
    process.exit(0);
  }
  let failures = 0;
  for (const f of files) {
    const trace = JSON.parse(await readFile(path.join(TRACES_DIR, f), 'utf8'));
    if (!Array.isArray(trace.turns)) continue;
    const res = runAssertions(trace.turns);
    const ok = tier1Passed(res);
    if (!ok) failures++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${f}`);
    for (const a of res.filter((a) => !a.passed)) console.log(`      ✗ ${a.name}: ${a.detail}`);
  }
  process.exit(failures ? 1 : 0);
}
