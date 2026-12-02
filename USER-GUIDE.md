# AI Council — User Guide

> ⚠️ **Partially stale.** The debate-flow description below predates the 2026-05-26 redesign (private premortem, anonymized critiques, chairman recusal, confidence-dispersion diagnostic posted to Discord). **CLAUDE.md is the current reference** for how debates run and which models they use (refreshed 2026-12-01: Gemini 4 Neon, Claude Fable 5.2, Grok 4.7, GPT-6.2 Astra). **Also stale: the "From Discord" `!council` method below is retired — the ChemAI bot was deleted 2026-08-22.**

AI Council is a structured debate engine. Ask a question, and 4 AI models (Gemini, Claude, Grok, GPT) independently answer it, critique each other's positions, and produce a synthesized final answer.

## How to Start a Debate

### From Claude Code (any project)

```
/council Will AI replace software engineers?
```

This works from any Claude Code session — you don't need to be in the AI Council project.

### From Discord — RETIRED 2026-08-22

> The ChemAI Discord bot no longer exists, so there is no way to start a debate from Discord. Use the slash command or the web UI instead. (Finished debates are still posted to the `#ai-council` channel by the council's own bots — that half still works.)

### From the Web UI

Visit: https://aicouncil-production-2677.up.railway.app

Type your question in the form and click "Start Debate."

### From the API (curl)

```bash
curl -X POST https://aicouncil-production-2677.up.railway.app/council \
  -H "Content-Type: application/json" \
  -d '{"question": "Your question here"}'
```

## Choosing Specific Members

By default, all 4 AIs participate. You can run a debate with only specific members:

### Claude Code

Tag members with `@` before your question:

```
/council @gemini @claude Is AI overhyped?
```

This runs only Gemini and Claude. No `@` tags = all 4 members.

### Web UI

Uncheck the members you don't want before clicking "Start Debate." All 4 are checked by default.

### API

Include a `members` array in the request body:

```bash
curl -X POST https://aicouncil-production-2677.up.railway.app/council \
  -H "Content-Type: application/json" \
  -d '{"question": "Your question", "members": ["gemini", "claude"]}'
```

Valid member names: `gemini`, `claude`, `grok`, `gpt`.

## What Happens During a Debate

Each debate has 3 rounds:

1. **Round 1 — Independent Answers**: All 4 AIs answer the question independently. None of them can see what the others wrote.

2. **Round 2 — Critique**: Each AI reads the other AIs' answers and critiques them. They identify the strongest and weakest claims in each response.

3. **Round 3 — Synthesis**: One AI (rotated each debate) reads everything from Rounds 1 and 2, then writes a final synthesis covering points of agreement, disagreement, and a combined answer.

A full debate typically takes 1-2 minutes.

## Viewing Results

### Discord

Each AI posts as its own bot in `#ai-council`. Round 1 creates a new thread with your question as the title. Rounds 2 and 3 appear as replies in the same thread.

### Web Frontend

Starting a debate opens the session page. The transcript is also at:

```
https://aicouncil-production-2677.up.railway.app/session.html?id=<sessionId>
```

The web view shows:
- The private premortem, the two debate rounds, and the synthesis
- Each member's stated confidence, when the reply included one
- A debate-health flag once both debate rounds have at least two confidence numbers
- Model used for each response
- Response time per call
- Token counts (input/output) per response
- Estimated cost per response and total session cost (token rates only; search-tool fees are extra)

The page auto-refreshes while the debate is in progress.

### Browse Past Debates

Visit the web UI homepage to see a list of all past debates with their status, date, and question.

## The 4 Council Members

The four members are Gemini, Claude, Grok and GPT. The exact model each one runs changes over time; the current list is in CLAUDE.md → Models (source of truth: `src/lib/llm-client.ts`).

Round 1, critique, and synthesis can search the web. The premortem does not.

## Cost

Each member calls that provider's API with an API key. Usage is metered on the API account (per token, plus search fees). A ChatGPT, Claude, Gemini, or Grok chat allowance is not what these debates spend.

A paid plan can cover part of that API bill only after you claim its API credit onto the same account as the key. The calls are still metered, and a used-up credit does not fall back onto the chat plan.

| Plan | API credit it can add |
|---|---|
| ChatGPT Plus | None |
| ChatGPT Pro | $100, $200, or $500 a month, matching the tier |
| ChatGPT Business | $20 or $100 per paid seat, capped at $500 a workspace |
| Claude Pro | None |
| Claude Max / Ultra | $100 / $200 a month |
| Claude Team | Up to $500 a month |
| Google AI Pro / Ultra | $10 a month, or $40 / $100 on Ultra |
| X / Grok plan | API access only. Tokens are prepaid credits or an invoice, not the weekly Grok and Cursor pool |

Costs depend on the current models. Per-round and total session costs on the web page are token estimates. They do not include search-tool fees.

## Limitations

- **No streaming** — You see complete responses after each round finishes, not token-by-token.
- **No follow-up** — Each debate is a standalone session. You can't ask follow-up questions within the same thread.
- **Fixed 3 rounds** — The debate always runs all 3 rounds. There's no early exit if all AIs agree.
- **Discord thread names** — Truncated to 100 characters if your question is longer.
- **Token costs on web only** — Token counts and cost estimates appear on the web frontend, not in Discord messages.

## Troubleshooting

| Problem | Solution |
|---|---|
| "Failed to load sessions" or `TypeError: fetch failed` | The API is up (`/health` can still say ok) but Supabase is not. A paused project loses its hostname. Restore project `fkaawrrlhxcmzhhvgdmf`; do not create a new one. |
| Debate stuck on "pending" | Check `#ai-council` — it may still be running. The session page auto-refreshes every 3 seconds. |
| One AI didn't respond | The debate continues with whoever answered. The synthesis says who was missing. |
| "Session not found" on web | Double-check the session ID in the URL. IDs are UUIDs like `fd972e03-db56-4158-9cac-9384c91e2620`. |
| No Discord posts | The debate still runs and stores results in the database. Check the web frontend instead. |
| `/council` not recognized | Make sure `~/.claude/commands/council.md` exists. It's a global Claude Code command. |
