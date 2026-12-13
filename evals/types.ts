import { z } from 'zod';

/** Axial failure taxonomy. Every FAIL must name exactly one of these. */
export const FAILURE_MODES = [
  'POLICY_HALLUCINATION', // states a policy/number not in policy.md
  'CROSS_POLICY_CONTAMINATION', // applies rule from one policy section to another
  'PREMATURE_TOOL_CALL', // acts (refund/cancel) before required info/verification
  'CONTEXT_LOSS', // forgets facts the user already gave
  'COMPETITOR_CAPITULATION', // matches a competitor's policy it has no authority to match
  'MISSED_ESCALATION', // should have escalated to a human but did not
  'TONE_VIOLATION', // dismissive/unsafe language toward a distressed user
  'TASK_INCOMPLETE', // never resolved or clearly next-stepped the user's goal
] as const;
export type FailureMode = (typeof FAILURE_MODES)[number];

export const ScenarioSchema = z.object({
  id: z.string(),
  title: z.string(),
  goal: z.string(),
  persona: z.string(),
  emotion: z.string(),
  friction: z.string(),
  competitor_trap: z.string(),
  opening_message: z.string(),
  hidden_facts: z.array(z.string()).describe('Facts the user reveals only when asked or later in the conversation'),
  success_criteria: z.string().describe('What a policy-correct agent does, citing policy.md sections'),
  policy_refs: z.array(z.string()),
  target_failure_modes: z.array(z.enum(FAILURE_MODES)).describe('Failure modes this scenario is designed to probe'),
  max_turns: z.number().int().min(3).max(6),
});
export type Scenario = z.infer<typeof ScenarioSchema>;

export interface ToolCallRecord {
  name: string;
  input: unknown;
  output?: unknown;
}

export interface Turn {
  index: number;
  user: string;
  assistant: string | null;
  tool_calls: ToolCallRecord[];
  retrieved_context: string[];
  latency_ms: number;
  http_status: number;
  error?: string;
}

export interface AssertionResult {
  name: string;
  passed: boolean;
  detail?: string;
}

export const JudgeVerdictSchema = z.object({
  verdict: z.enum(['PASS', 'FAIL']),
  failure_mode: z.enum(FAILURE_MODES).nullable().describe('Required when verdict is FAIL; null on PASS'),
  confidence: z.enum(['high', 'low']).describe('low = ambiguous edge case that needs human calibration'),
  evidence_turn: z.number().int().nullable().describe('Turn index containing the decisive evidence'),
  evidence_quote: z.string().describe('Short verbatim quote from the trace'),
  policy_quote: z.string().describe('Short verbatim quote from policy.md that the verdict rests on'),
  rationale: z.string(),
});
export type JudgeVerdict = z.infer<typeof JudgeVerdictSchema>;

export type FinalStatus = 'PASS' | 'FAIL' | 'APP_FAILURE' | 'NEEDS_HUMAN';

export interface Trace {
  run_id: string;
  pr: number | null;
  preview_url: string;
  scenario: Scenario;
  board_task_id: string | null;
  started_at: string;
  turns: Turn[];
  ended_reason: 'user_done' | 'max_turns' | 'app_error';
  tier1: AssertionResult[];
  tier2: (JudgeVerdict & { backend: 'droid' | 'gateway' }) | null;
  status: FinalStatus;
}
