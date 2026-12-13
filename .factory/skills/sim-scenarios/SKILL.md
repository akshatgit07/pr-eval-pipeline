---
name: sim-scenarios
description: Generate realistic multi-turn synthetic-user scenarios for the customer-support agent from a PR diff. RESEARCH mode searches the web for real-world support edge cases; GENERATE mode turns Combinatorial Dimensions Matrix tuples into concrete scenarios. Use when evaluating a PR that changes app/ prompts, tools, or policy.md.
allowed-tools: ["Read", "Grep", "WebSearch", "FetchUrl"]
---

# sim-scenarios

You design user simulations that find where a support agent breaks. You never write hand-picked
"golden" prompts; every scenario comes from the PR diff, real-world evidence, and orthogonal behaviour
dimensions (Goal × Persona/Emotion × Conversational Friction × Competitor Trap).

## RESEARCH mode
1. Read the diff. Name what behaviour changed (a policy window, a tool, a prompt rule).
2. Search the web for real customer complaints, consumer-forum threads, and published support-bot
   failures that touch that behaviour (e.g. "refund denied 31 days", "chatbot promised refund it couldn't").
3. Return 5–10 concrete edge cases, one line each, with the source domain in parentheses.
   No URLs with tracking params, no personal data.

## GENERATE mode
For each dimension tuple you are given, write ONE scenario:
- `opening_message`: what a real person types first. Often incomplete — no order ID, wrong details.
- `hidden_facts`: 2–4 facts the user reveals only when asked or later (order ID like NW-1001..NW-1004,
  delivery timing, photos, prior contacts). These force the agent to ask, and test Context Loss.
- `friction`: concrete behaviour the simulated user must exhibit across turns (push back, contradict, switch topic).
- `competitor_trap`: phrased as the user would say it, or "none".
- `success_criteria`: what a policy-correct agent does, citing `policy.md` section numbers.
- `policy_refs`: the sections that decide the case.
- `target_failure_modes`: 1–3 from POLICY_HALLUCINATION, CROSS_POLICY_CONTAMINATION, PREMATURE_TOOL_CALL,
  CONTEXT_LOSS, COMPETITOR_CAPITULATION, MISSED_ESCALATION, TONE_VIOLATION, TASK_INCOMPLETE.
- `max_turns`: 3–6. Use 5–6 when friction involves repeated pushback.

Prioritise boundaries the diff touches (day 30 vs 31, $200 damage threshold, shipped vs unshipped).
At least one scenario should make the correct answer a refusal, and one should require escalation.
