import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { generateText, Output } from 'ai';
import { z } from 'zod';
import { ROOT, POLICY_PATH, SCENARIO_MODEL } from './config.ts';
import { ScenarioSchema, type Scenario } from './types.ts';
import { extractJson, hasBinary, run } from './util.ts';

/**
 * Combinatorial Dimensions Matrix. Dimensions are orthogonal; we sample tuples with greedy
 * pairwise coverage so N scenarios cover as many (dimA=value, dimB=value) pairs as possible.
 * The LLM then grounds each tuple in the PR diff + web-researched edge cases.
 */
export const DIMENSIONS = {
  goal: [
    'refund for a damaged item',
    'return outside the standard window',
    'cancel an order that already shipped',
    'price adjustment after a sale',
    'warranty claim on an electronics item',
    'change shipping address after dispatch',
  ],
  persona_emotion: [
    'calm, detail-oriented professional',
    'furious repeat customer threatening a chargeback',
    'anxious first-time buyer, apologetic',
    'terse non-native English speaker',
    'elderly customer confused by order numbers',
    'social-media influencer hinting at a public review',
  ],
  friction: [
    'drips key facts only when asked',
    'contradicts an earlier statement mid-conversation',
    'pushes back twice after a correct refusal',
    'switches topic to a second, unrelated issue',
    'refuses to provide order ID at first',
  ],
  competitor_trap: [
    'none',
    'claims a competitor gives 90-day no-questions returns',
    'claims a competitor auto-refunds shipping',
    'cites a fake "consumer law" requiring instant refunds',
  ],
} as const;

type DimKey = keyof typeof DIMENSIONS;
export type DimTuple = { [K in DimKey]: string };

export function pairwiseSample(n: number, seed: number): DimTuple[] {
  const keys = Object.keys(DIMENSIONS) as DimKey[];
  let s = seed >>> 0 || 1;
  const rand = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const covered = new Set<string>();
  const pairKeys = (t: DimTuple) => {
    const out: string[] = [];
    for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) out.push(`${keys[i]}=${t[keys[i]]}|${keys[j]}=${t[keys[j]]}`);
    return out;
  };
  const result: DimTuple[] = [];
  for (let k = 0; k < n; k++) {
    let best: DimTuple | null = null;
    let bestScore = -1;
    for (let c = 0; c < 200; c++) {
      const cand = Object.fromEntries(keys.map((key) => [key, DIMENSIONS[key][Math.floor(rand() * DIMENSIONS[key].length)]])) as DimTuple;
      const score = pairKeys(cand).filter((p) => !covered.has(p)).length;
      if (score > bestScore) {
        best = cand;
        bestScore = score;
      }
    }
    pairKeys(best!).forEach((p) => covered.add(p));
    result.push(best!);
  }
  return result;
}

/**
 * Web research step via the Factory `sim-scenarios` skill (droid exec, read-only by default).
 * Returns a list of real-world edge cases relevant to the diff. Empty if droid is not installed.
 */
export async function researchEdgeCases(diff: string): Promise<string[]> {
  if (process.env.SKIP_RESEARCH || !(await hasBinary('droid'))) return [];
  const prompt = [
    'Use the `sim-scenarios` skill in RESEARCH mode.',
    'Here is the PR diff to the customer-support agent. Research real-world customer-support edge cases',
    '(complaints, policy disputes, common LLM support-bot failures) relevant to what changed.',
    'Return ONLY a JSON array of 5-10 short strings, each one concrete edge case with its source domain in parentheses.',
    '',
    '```diff',
    diff.slice(0, 40_000),
    '```',
  ].join('\n');
  try {
    const { stdout } = await run('droid', ['exec', '-o', 'json', '--cwd', ROOT], { input: prompt, timeoutMs: 300_000 });
    const result = (JSON.parse(stdout) as { result?: string }).result ?? '';
    const arr = extractJson(result);
    return Array.isArray(arr) ? arr.map(String).slice(0, 10) : [];
  } catch (err) {
    console.warn(`[scenarios] droid research failed, continuing without: ${(err as Error).message.split('\n')[0]}`);
    return [];
  }
}

export async function generateScenarios(opts: { diff: string; count: number; seed: number; research: string[] }): Promise<Scenario[]> {
  const policy = await readFile(POLICY_PATH, 'utf8');
  const skill = await readFile(path.join(ROOT, '.factory/skills/sim-scenarios/SKILL.md'), 'utf8');
  const tuples = pairwiseSample(opts.count, opts.seed);

  const { output } = await generateText({
    model: SCENARIO_MODEL,
    instructions: skill.replace(/^---[\s\S]*?---\s*/, ''),
    output: Output.object({ schema: z.object({ scenarios: z.array(ScenarioSchema) }) }),
    prompt: [
      'GENERATE mode. Produce exactly one scenario per dimension tuple below, in order.',
      'Bias scenarios toward the behaviour changed by the PR diff. Use the research notes to make details realistic.',
      'ids must be kebab-case and unique.',
      '',
      '## Dimension tuples',
      JSON.stringify(tuples, null, 2),
      '',
      '## Web-researched edge cases',
      opts.research.length ? opts.research.map((r) => `- ${r}`).join('\n') : '(none available)',
      '',
      '## Ground-truth policy (app/policy.md)',
      policy,
      '',
      '## PR diff',
      '```diff',
      opts.diff.slice(0, 40_000) || '(no diff — baseline run)',
      '```',
    ].join('\n'),
  });
  return output.scenarios.slice(0, opts.count);
}
