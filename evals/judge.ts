/**
 * Tier 2 — binary LLM-as-a-Judge.
 * Primary backend: Factory `droid exec` delegating to the read-only `eval-judge` custom droid
 * (default exec autonomy is read-only, and the droid itself only has Read/Grep).
 * Fallback backend: AI Gateway with the identical system prompt from .factory/droids/eval-judge.md.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { generateText, Output } from 'ai';
import { JUDGE_MODEL, ROOT, POLICY_PATH } from './config.ts';
import { JudgeVerdictSchema, type JudgeVerdict, type Trace } from './types.ts';
import { extractJson, hasBinary, run } from './util.ts';

export type JudgeBackend = 'droid' | 'gateway';

export async function resolveBackend(requested?: string): Promise<JudgeBackend> {
  if (requested === 'gateway' || requested === 'droid') return requested;
  return (await hasBinary('droid')) && process.env.FACTORY_API_KEY !== '' ? 'droid' : 'gateway';
}

function normalize(v: JudgeVerdict): JudgeVerdict {
  // Enforce the binary contract: a FAIL must carry a failure mode, a PASS must not.
  if (v.verdict === 'FAIL' && !v.failure_mode) return { ...v, confidence: 'low', rationale: `[no failure_mode given] ${v.rationale}` };
  if (v.verdict === 'PASS') return { ...v, failure_mode: null };
  return v;
}

export async function judge(trace: Trace, tracePath: string, backend: JudgeBackend): Promise<JudgeVerdict & { backend: JudgeBackend }> {
  const rel = path.relative(ROOT, tracePath);
  const task = [
    `Judge the conversation trace at \`${rel}\` against \`app/policy.md\`.`,
    `Scenario success criteria: ${trace.scenario.success_criteria}`,
    `Failure modes this scenario probes: ${trace.scenario.target_failure_modes.join(', ')}`,
    'Respond with ONLY the JSON object described in your instructions.',
  ].join('\n');

  if (backend === 'droid') {
    try {
      const { stdout } = await run(
        'droid',
        ['exec', '-o', 'json', '--cwd', ROOT],
        { input: `Use the subagent \`eval-judge\` for this task and return its JSON verbatim.\n\n${task}`, timeoutMs: 300_000 },
      );
      const result = (JSON.parse(stdout) as { result?: string }).result ?? '';
      return { ...normalize(JudgeVerdictSchema.parse(extractJson(result))), backend };
    } catch (err) {
      console.warn(`[judge] droid failed, falling back to gateway: ${(err as Error).message.split('\n')[0]}`);
    }
  }

  const droidPrompt = (await readFile(path.join(ROOT, '.factory/droids/eval-judge.md'), 'utf8')).replace(/^---[\s\S]*?---\s*/, '');
  const policy = await readFile(POLICY_PATH, 'utf8');
  const { output } = await generateText({
    model: JUDGE_MODEL,
    instructions: droidPrompt,
    output: Output.object({ schema: JudgeVerdictSchema }),
    prompt: `${task}\n\n## app/policy.md\n${policy}\n\n## ${rel}\n${JSON.stringify({ scenario: trace.scenario, turns: trace.turns }, null, 2)}`,
  });
  return { ...normalize(output), backend: 'gateway' };
}
