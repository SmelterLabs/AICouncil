# AI Council — User Guide

> ⚠️ **Partially stale — this project is not actively maintained.** The debate-flow description below predates the 2026-05-26 redesign (which added a private premortem round, anonymized critiques, chairman recusal from the debate, and a confidence-dispersion diagnostic posted to Discord), and the member/model/pricing details are unmaintained. **CLAUDE.md is the current reference** for how debates actually run. **Also stale: the "From Discord" `!council` method below is retired — the ChemAI bot was deleted 2026-08-22.**

> **Cutover in progress (2026-12-02).** This file describes the Forge build on branch `forge-subscription`: one service on Forge, members on subscription CLIs. Since 2026-12-02 `/council` points at Forge. The old Railway + Trigger.dev deployment still exists and still serves `master` until it is deleted. Remaining steps: TECHNICAL-GUIDE → Cutover checklist.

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

Visit: https://forge.tail3b3988.ts.net:8449

Type your question in the form and click "Start Debate." The address only opens from a device on the tailnet (PC, phone with Tailscale on); it is not on the public internet.

### From the API (curl)

```bash
curl -X POST https://forge.tail3b3988.ts.net:8449/council \
  -H "Content-Type: application/json" \
  -d '{"question": "Your question here"}'
```

## Facts to take as given

Under the question there is an optional box for facts. Every model treats what you put there as true and reasons from it, even where it would otherwise doubt it. Use it when the answer depends on your situation ("the server has two drives", "I have $40K to spend") and you don't want the models guessing or arguing about it.

To see how the answer depends on a fact, open a finished debate and click "Run again with changed facts": the home page comes back filled in, you change a fact, and start it again.

After the debate is over, the chair checks your facts and the page lists any that look wrong, under the facts box. That check runs only after the result is written, so it never changes the answer; it's there to catch a fact you got wrong by mistake.

The facts go to all four vendors, so leave out account numbers and anything private.

## Choosing a Format

Pick one on the home page, or put the mode first in the slash command (`/council deep Should I...`). From Hermes, the `council` skill does the same (`/council premortem ...`).

| Format | Time | Use it for |
|---|---|---|
| Quick | about 3 min | A fast gut check. Short answers, one critique, no premortem. |
| Standard | about 5 min | Most questions. The default. |
| Deep | about 10 min | Decisions you can't afford to get wrong. Each model reasons a different way, then they reflect and map each other's assumptions. The result lists each model's best unique idea and what would prove it wrong. |
| Forecast | about 7 min | Predictions and estimates. Every model gives a number before and after the critiques; the page shows them and the median. |
| Premortem | about 4 min | A decision you've already made. Each model writes how it fails; the chair ranks the risks and says what to change. |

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
curl -X POST https://forge.tail3b3988.ts.net:8449/council \
  -H "Content-Type: application/json" \
  -d '{"question": "Your question", "members": ["gemini", "claude"]}'
```

Valid member names: `gemini`, `claude`, `grok`, `gpt`.

## What Happens During a Debate

Each debate has 3 rounds:

1. **Round 1 — Independent Answers**: All 4 AIs answer the question independently. None of them can see what the others wrote.

2. **Round 2 — Critique**: Each AI reads the other AIs' answers and critiques them. They identify the strongest and weakest claims in each response.

3. **Round 3 — Synthesis**: One AI (rotated each debate) reads everything from Rounds 1 and 2, then writes a final synthesis covering points of agreement, disagreement, and a combined answer.

A full debate takes about 5 minutes on the subscription CLIs (the old API build took 1-2).

## Viewing Results

### Discord

Each AI posts as its own bot in `#ai-council`. Round 1 creates a new thread with your question as the title. Rounds 2 and 3 appear as replies in the same thread.

### Web Frontend

After starting a debate, you get a session ID. View the full transcript at:

```
https://forge.tail3b3988.ts.net:8449/session.html?id=<sessionId>
```

The page puts the answer first (redesigned 2026-12-02):
- The result: the chair's recommendation and its confidence out of 10
- Where they disagreed, one line each, opening to the detail
- A podium for each member showing its confidence before and after the critiques
- Below that, the exchange in speaking order: opening answers, then critiques addressed to the member they answer
- "Run details" at the bottom: model, seconds and token counts per call

The page auto-refreshes while the debate is in progress.

### Browse Past Debates

Visit the web UI homepage to see a list of all past debates with their status, date, and question.

## The 4 Council Members

The four members are Gemini, Claude, Grok and GPT. The exact model each one runs changes over time; the current list is in CLAUDE.md → Models (source of truth: `src/lib/llm-client.ts`).

All 4 models have web search enabled, so they can look up current information when answering. Each runs through its vendor's own command-line agent on a flat-rate subscription (Claude Max, ChatGPT Pro, SuperGrok, Google AI Ultra), not a per-token API key.

## Cost

Debates draw on the four subscriptions' allowances instead of per-token billing, so there is no per-debate charge and the web frontend shows no cost estimate for new debates. Each debate does use up part of each plan's 5-hour and weekly limits.

## Limitations

- **No streaming** — You see complete responses after each round finishes, not token-by-token.
- **No follow-up** — Each debate is a standalone session. You can't ask follow-up questions within the same thread.
- **Fixed 3 rounds** — The debate always runs all 3 rounds. There's no early exit if all AIs agree.
- **Discord thread names** — Truncated to 100 characters if your question is longer.
- **Token counts on web only** — Token counts appear on the web frontend, not in Discord messages.
- **A restart ends a running debate** — Debates run inside the service; if it restarts mid-debate the debate is marked failed and has to be started again.

## Troubleshooting

| Problem | Solution |
|---|---|
| Debate stuck on "pending" | Check `#ai-council` — it may still be running. The web page auto-refreshes every 3 seconds. |
| One AI didn't respond | If one AI fails, the debate may stop at that point. Check the web frontend for error messages. A sign-in or usage-limit message means that member's subscription CLI on Forge needs signing in again or has hit its plan limit. |
| "Session not found" on web | Double-check the session ID in the URL. IDs are UUIDs like `fd972e03-db56-4158-9cac-9384c91e2620`. |
| No Discord posts | The debate still runs and stores results in the database. Check the web frontend instead. |
| `/council` not recognized | Make sure `~/.claude/commands/council.md` exists. It's a global Claude Code command. |
