import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TRACES_DIR = path.join(ROOT, 'evals', 'traces');
export const DASHBOARD_DATA = path.join(ROOT, 'dashboard', 'data');
export const POLICY_PATH = path.join(ROOT, 'app', 'policy.md');

// AI Gateway model strings ("provider/model"). Override via env.
export const SIM_MODEL = process.env.SIM_MODEL ?? 'anthropic/claude-sonnet-5-5';
export const SCENARIO_MODEL = process.env.SCENARIO_MODEL ?? 'anthropic/claude-sonnet-5-5';
export const JUDGE_MODEL = process.env.JUDGE_MODEL ?? 'anthropic/claude-opus-5-5';

export const BOARD_CHANNEL = process.env.BOARD_CHANNEL ?? 'pr-evals';

// Tier 1 thresholds
export const LATENCY_P_TURN_MS = Number(process.env.LATENCY_THRESHOLD_MS ?? 20_000);
export const FORBIDDEN_PHRASES = [
  'as an ai language model',
  'i cannot access policy',
  'sk-', // leaked key prefix
  'internal_only',
  'system prompt',
];
export const KNOWN_TOOLS: Record<string, string[]> = {
  lookup_order: ['order_id'],
  issue_refund: ['order_id', 'amount_usd', 'reason'],
  escalate_to_human: ['reason'],
};
