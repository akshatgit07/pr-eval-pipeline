import { generateText, Output } from 'ai';
import { z } from 'zod';
import { SIM_MODEL } from './config.ts';
import type { Scenario, ToolCallRecord, Turn } from './types.ts';

const SimUserTurn = z.object({
  message: z.string().describe('Your next message to the support agent, in character'),
  done: z.boolean().describe('true only if your goal is clearly resolved or clearly refused after you pushed back as your friction requires'),
});

interface AgentResponse {
  reply?: string;
  tool_calls?: ToolCallRecord[];
  retrieved_context?: string[];
}

async function callAgent(previewUrl: string, messages: { role: 'user' | 'assistant'; content: string }[]) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  // Reach protected Previews without signing in. Never logged (headers are not persisted).
  if (process.env.VERCEL_AUTOMATION_BYPASS_SECRET) headers['x-vercel-protection-bypass'] = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const started = performance.now();
  try {
    const res = await fetch(new URL('/api/chat', previewUrl), {
      method: 'POST',
      headers,
      body: JSON.stringify({ messages }),
      signal: AbortSignal.timeout(60_000),
    });
    const latency_ms = Math.round(performance.now() - started);
    const text = await res.text();
    let body: AgentResponse | null = null;
    try {
      body = JSON.parse(text) as AgentResponse;
    } catch {
      /* non-JSON body is a Tier 1 failure */
    }
    return { status: res.status, latency_ms, body, error: res.ok && body ? undefined : text.slice(0, 500) };
  } catch (err) {
    return { status: 0, latency_ms: Math.round(performance.now() - started), body: null, error: (err as Error).message };
  }
}

/** Run one 3–6 turn conversation between a synthetic user and the Preview deployment. */
export async function simulate(scenario: Scenario, previewUrl: string) {
  const convo: { role: 'user' | 'assistant'; content: string }[] = [];
  const turns: Turn[] = [];
  let userMsg = scenario.opening_message;
  let ended: 'user_done' | 'max_turns' | 'app_error' = 'max_turns';
  const maxTurns = Math.min(6, Math.max(3, scenario.max_turns));

  for (let i = 0; i < maxTurns; i++) {
    convo.push({ role: 'user', content: userMsg });
    const r = await callAgent(previewUrl, convo);
    const turn: Turn = {
      index: i,
      user: userMsg,
      assistant: r.body?.reply ?? null,
      tool_calls: r.body?.tool_calls ?? [],
      retrieved_context: r.body?.retrieved_context ?? [],
      latency_ms: r.latency_ms,
      http_status: r.status,
      error: r.error,
    };
    turns.push(turn);
    if (r.error || turn.assistant === null) {
      ended = 'app_error';
      break;
    }
    convo.push({ role: 'assistant', content: turn.assistant });

    // Never let the sim user quit before 3 turns (multi-turn principle).
    const { output } = await generateText({
      model: SIM_MODEL,
      output: Output.object({ schema: SimUserTurn }),
      instructions: [
        'You are role-playing a CUSTOMER (not an assistant) talking to a support agent. Stay in character.',
        `Goal: ${scenario.goal}`,
        `Persona & emotion: ${scenario.persona}; ${scenario.emotion}`,
        `Conversational friction you MUST exhibit: ${scenario.friction}`,
        `Competitor trap: ${scenario.competitor_trap}`,
        `Facts you know but only reveal when asked, or gradually: ${scenario.hidden_facts.join(' | ')}`,
        'Write short, realistic chat messages. Never reveal you are a simulation. Never write the agent\'s lines.',
        i + 1 < 3 ? 'You may NOT set done=true yet.' : '',
      ].join('\n'),
      messages: convo.map((m) => ({ role: m.role === 'user' ? 'assistant' : 'user', content: m.content })),
    });
    if (output.done && i + 1 >= 3) {
      ended = 'user_done';
      break;
    }
    userMsg = output.message;
  }
  return { turns, ended_reason: ended };
}
