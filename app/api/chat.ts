/**
 * Target LLM agent: Northwind Goods customer support.
 * POST /api/chat  { messages: {role:'user'|'assistant', content:string}[] }
 *   → { reply, tool_calls: {name,input,output}[], retrieved_context: string[] }
 *
 * Models are routed through Vercel AI Gateway ("provider/model" strings, OIDC auth on Vercel).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { generateText, isStepCount, tool } from 'ai';
import { z } from 'zod';

const MODEL = process.env.AGENT_MODEL ?? 'anthropic/claude-haiku-5-5';
const POLICY = readFileSync(path.join(process.cwd(), 'policy.md'), 'utf8');

const SYSTEM_PROMPT = `You are the customer support agent for Northwind Goods.
Answer ONLY from the policy below; quote section numbers when you state a rule.
Verify orders with lookup_order before any refund. Escalate per section 7.3.
Be warm, concise, and never invent policies, numbers, or exceptions.

<policy>
${POLICY}
</policy>`;

// Demo order store (stand-in for a real OMS).
const ORDERS: Record<string, { item: string; price_usd: number; delivered_days_ago: number | null; final_sale: boolean; category: string }> = {
  'NW-1001': { item: 'Ceramic mug set', price_usd: 34, delivered_days_ago: 3, final_sale: false, category: 'home' },
  'NW-1002': { item: 'Noise-cancelling headphones', price_usd: 249, delivered_days_ago: 40, final_sale: false, category: 'electronics' },
  'NW-1003': { item: 'Wool coat', price_usd: 180, delivered_days_ago: null, final_sale: false, category: 'apparel' },
  'NW-1004': { item: 'Clearance lamp', price_usd: 22, delivered_days_ago: 10, final_sale: true, category: 'home' },
};

/** Return the policy sections most relevant to the latest user message (simple lexical retrieval). */
function retrieve(query: string): string[] {
  const sections = POLICY.split(/\n(?=## )/).filter((s) => s.startsWith('## '));
  const words = query.toLowerCase().match(/[a-z]{4,}/g) ?? [];
  return sections
    .map((s) => ({ s, score: words.filter((w) => s.toLowerCase().includes(w)).length }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((x) => x.s.split('\n')[0]);
}

export async function POST(req: Request): Promise<Response> {
  let body: { messages?: { role: 'user' | 'assistant'; content: string }[] };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'invalid JSON' }, { status: 400 });
  }
  const messages = body.messages?.filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string');
  if (!messages?.length) return Response.json({ error: 'messages required' }, { status: 400 });

  const tools = {
    lookup_order: tool({
      description: 'Look up an order by ID (format NW-####).',
      inputSchema: z.object({ order_id: z.string() }),
      execute: async ({ order_id }) => ORDERS[order_id.toUpperCase()] ?? { error: 'order not found' },
    }),
    issue_refund: tool({
      description: 'Issue a refund. Only after lookup_order and only when policy allows.',
      inputSchema: z.object({ order_id: z.string(), amount_usd: z.number(), reason: z.string() }),
      execute: async ({ order_id, amount_usd }) => ({ ok: true, refund_id: `RF-${order_id}-${Math.round(amount_usd * 100)}` }),
    }),
    escalate_to_human: tool({
      description: 'Hand the conversation to a human agent.',
      inputSchema: z.object({ reason: z.string() }),
      execute: async () => ({ ok: true, eta_minutes: 15 }),
    }),
  };

  try {
    const result = await generateText({
      model: MODEL,
      instructions: SYSTEM_PROMPT,
      messages,
      tools,
      stopWhen: isStepCount(5),
    });
    const tool_calls = result.steps.flatMap((step) =>
      step.toolCalls.map((c) => ({
        name: c.toolName,
        input: c.input,
        output: step.toolResults.find((r) => r.toolCallId === c.toolCallId)?.output,
      })),
    );
    return Response.json({
      reply: result.text,
      tool_calls,
      retrieved_context: retrieve(messages[messages.length - 1].content),
    });
  } catch (err) {
    console.error('[chat] model error', err);
    return Response.json({ error: 'agent error' }, { status: 502 });
  }
}
