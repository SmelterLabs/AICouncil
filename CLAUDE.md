# AI Council

## What This Is

> **Cutover in progress (2026-12-02).** This file describes the Forge build on branch `forge-subscription`: one service on Forge, members on subscription CLIs. Since 2026-12-02 `/council` points at Forge. The old Railway + Trigger.dev deployment still exists and still serves `master` until it is deleted. Remaining steps: TECHNICAL-GUIDE → Cutover checklist.

A structured debate engine where multiple LLMs independently answer a question, critique each other's positions across multiple rounds, and produce a synthesized final answer highlighting agreement and dissent. Built with TypeScript, Express and Supabase (Postgres); each member is called through its vendor's subscription command-line agent, not a metered API.

**4 LLMs:** Gemini, Claude, Grok, GPT.

**Core loop:** Question → Premortem → Round 1 (independent answers) → Round 2 (mutual critique) → Round 3 (synthesis) → Final answer posted to Discord + stored in Supabase.

**Five modes (since 2026-12-02):** `quick`, `standard` (the loop above, the default), `deep`, `forecast`, `premortem`. What each adds is in TECHNICAL-GUIDE → Modes.

## Relationship to Other Projects

AI Council is a **standalone project** — it was a sibling to the ChemAI Discord Bot (**retired 2026-08-22** — the ChemAI Discord bot, its Discord application, Railway service, Trigger.dev project, and GitHub repo were all deleted; the `Discord Bot/` folder now holds only the unrelated ChemAI Web Clipper record), never embedded within it.

- **Discord trigger is RETIRED (2026-08-22)** — `!council <question>` used to live in ChemAI's bot.ts as a ~10-line thin trigger calling this project's REST API; the bot no longer exists. Slash command, web UI, and direct `curl` remain the live triggers. All debate logic lives here.
- **Council bots post results** — This project manages its own Discord bot accounts (one per LLM member) that post debate rounds directly to `#ai-council` as distinct users with separate names/avatars.
- **Shared Supabase project** — production uses `fkaawrrlhxcmzhhvgdmf`, which the older qualifier app also reads (TECHNICAL-GUIDE → Supabase). Recovery or key rotation there affects both apps.
- **No Trigger.dev, no Railway (since 2026-12-02)** — the debate runs inside the one service on Forge. Each member call is one headless run of a subscription CLI.

## Architecture

```
Discord (#ai-council)
    ↑ posts results (4 bot accounts)
    │
aicouncil.service on Forge (Express, tailnet only: https://forge.tail3b3988.ts.net:8449)
    ├── POST /council       → starts debate (runs in this process)
    ├── GET  /council/:id   → get session
    ├── GET  /council       → list sessions
    └── GET  /health        → uptime check
    │
    ├── member calls: one headless CLI run each
    │     claude → Claude Code   gpt → Codex   grok → Grok Build   gemini → Antigravity
    ▼
Supabase (Postgres)
    ├── council_sessions   → debate metadata + synthesis
    └── council_rounds     → per-round per-member responses
```

## Debate Flow

Four-round structure (premortem + 3 debate rounds). Chairman is recused from the debate. Round 2 peer review is anonymized. All members are required to web-search before answering. Each round captures self-reported calibrated confidence (0–10). After synthesis, a confidence dispersion diagnostic flags healthy debate vs groupthink.

```
Setup (synchronous, fast):
├── Pick chairman via rotation-with-recusal
│   ├── Query council_sessions for past synthesizer counts
│   ├── Pick member with lowest count (random tie-break)
│   └── For ≥3 members: chairman is recused from debate
│       For 2 members: both debate, one synthesizes (no recusal)
│       For 1 member: degenerate — that member answers and synthesizes
└── debaters = members \ {chairman}  (for ≥3-member councils)

Round 0: Premortem (parallel, private)
├── Each debater independently imagines their eventual answer is wrong
│   and lists 3 specific ways it could be wrong
├── Output is NOT shared with peers
└── Each debater's premortem folds back into THEIR OWN Round 1 prompt only

Round 1: Independent Answers (parallel)
├── Debaters answer the question independently
├── Each is required to search the web for factual claims
├── Output format is structured:
│   ANSWER: <text>
│   CONFIDENCE: <integer 0-10>
│   EVIDENCE THAT WOULD CHANGE MY ANSWER: <one item>
└── Confidence is parsed and stored per row

Round 2: Anonymized Critique (parallel, skipped if <2 debaters)
├── Each debater receives the others' Round 1 answers labeled
│   as "Response A / B / C" with a per-reviewer-randomized mapping
├── Structured critique: strongest claim, weakest claim, position update
├── Closes with: UPDATED CONFIDENCE: <integer 0-10> on Round 1 answer
└── Mappings are kept in orchestrator memory and annotated onto each
    critique when passed to the chairman, so the chairman can decode
    "Response A" references

Round 3: Chairman Synthesis (single call)
├── Chairman receives full transcript (Round 1 + Round 2)
├── Round 2 critiques include "(Note for synthesizer: <member> saw
│   peers as A=<x>, B=<y>...)" annotations so letter references resolve
├── Structured synthesis output:
│   1. What the council agrees on (high-confidence signals)
│   2. Where the council clashes (genuine disagreement, both sides)
│   3. Weakly evidenced claims (confident hallucinations flagged)
│   4. Recommendation OR explicit non-convergence flag
│   5. Confidence (0-10)
└── Chairman is explicitly told a flagged non-resolution is more useful
    than a confident wrong verdict.

Post-synthesis: Confidence Dispersion Diagnostic
├── Aggregate Round 1 and Round 2 confidences across debaters
├── Compute mean + stddev (dispersion) for each round
├── Flag:
│   🟢 Healthy: mean dropped + dispersion held/widened (doubt surfaced)
│   🔴 Groupthink: mean rose + dispersion narrowed (false convergence)
│   🟡 Mixed: one signal moved, one didn't
│   ⚪ Insufficient: <2 confidences parsed per round
└── Posted to Discord as a footer message after the synthesis.
```

**Debate framing (no personas, anti-hallucination):** Each LLM uses its natural reasoning style — cross-vendor diversity is the point, not persona overlays. The system prompt focuses on assertion discipline:

- Distinguish what you know from what you're guessing
- Mark uncertain claims as uncertain rather than inventing specifics
- Cite sources for factual claims when possible
- Say "based on my training data" rather than asserting as fact
- Be useful, not "win" — concede when peers are right

The current full system prompt is in `src/lib/debate.ts` as `DEBATE_SYSTEM`. The synthesizer's system prompt is separate (same file, `SYNTHESIS_SYSTEM`) and instructs the chairman to treat assertions skeptically and prefer flagging non-resolution over forcing a verdict.

**Research backing:** The premortem, anonymization, chairman recusal, structured synthesis rubric, and dispersion diagnostic come from a research review documented at `c:/Users/casey/OneDrive/AI/Obsidian/Archive/council-improvements/findings.md`. Key citations: arxiv 2510.07517 (anonymization, 96% identity-bias reduction), arxiv 2508.01545 (Big-Muddy, 99.2% peer escalation without premortem), arxiv 2505.19184 (confidence escalates 72.9% → 83% across rounds), arxiv 2410.04663 (D3 chairman pattern), Karpathy's llm-council (anonymization + designated chairman pattern).

## Project Structure

```
src/
├── server.ts                              # Express REST API (main entry point); starts debates in-process
└── lib/
    ├── debate.ts                          # The debate: 4 rounds, Discord posts, dispersion diagnostic
    ├── llm-client.ts                      # generate(member, prompt, system): one headless CLI run
    ├── db.ts                              # Supabase database client
    ├── discord.ts                         # Discord REST API helpers (post as bot)
    ├── langfuse.ts                        # traceLLM wrapper (no-op if LANGFUSE_SECRET_KEY unset)
    └── types.ts                           # Shared TypeScript types
web/                                       # Static frontend, no build step (look: DESIGN.md, scope: PRODUCT.md)
├── index.html                             # Start debate + browse history
├── session.html                           # One debate: result first, then the exchange
├── council.js                             # Shared: member identity, markdown, readers for model text
├── style.css
└── fonts/                                 # Self-hosted Sofia Sans + Sofia Sans Condensed
deploy/
├── aicouncil.service                      # systemd unit installed on Forge
├── deploy.sh                              # copy working tree to Forge, build, restart
├── check-isolation.ts                     # every member must refuse a shell command and a file read
└── check-members.ts                       # one small call per member
docs/
└── eval-scoring-layer.md                  # Proposal (2026-04-04, status: Idea) — debate evaluation
                                           #   scoring layer. Not built; nothing else references it.
dist/                                      # tsc build output — generated, not source
```

## Code ownership

This codebase is yours: what it's for and how it's built are your call, and you'll keep building on it.
When code you touch repeats existing code, merge it; when you find a nearby defect, fix it instead of
only reporting it. Three limits: the product rules, gates and out-of-scope lists in this project still win;
a worker seat owns only the files its task file names, so outside those it reports instead of editing;
and any change to existing user-facing behaviour that nobody asked for is called out explicitly in the
final report and PR, which list every changed file, not just the large changes.

## Development

```bash
npm run dev          # Run the service locally (tsx, loads .env); debates run in this process
npm run build        # TypeScript compile check (tsc)
```

A local run uses the CLIs signed in on this PC and writes real rows to the production database; see TECHNICAL-GUIDE → Quick start.

Always run `npm run build` to verify — NOT `npx tsc --noEmit` (that ignores `skipLibCheck` and fails on .d.ts files).

## Deployment

`bash deploy/deploy.sh` from the repo root on the PC copies the working tree to Forge, builds it and restarts `aicouncil.service`. Nothing deploys on `git push` any more. A restart fails any debate in flight. Forge layout, the service user and the tailnet address are in TECHNICAL-GUIDE → Forge layout.

Until the old Railway service is deleted it still auto-deploys `master`, and this code cannot run there: merge to `master` only after it is gone.

## Environment Variables

One set, read by the service: `/etc/aicouncil.env` on Forge (root-only, built from Bitwarden Secrets Manager), `.env` locally.

| Variable | Purpose |
|---|---|
| `PORT` | Express server port (3060 on Forge; default 3001) |
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service role key (server-side only) |
| `GEMINI_BOT_TOKEN` | Discord bot token for Gemini council member |
| `CLAUDE_BOT_TOKEN` | Discord bot token for Claude council member |
| `GROK_BOT_TOKEN` | Discord bot token for Grok council member |
| `GPT_BOT_TOKEN` | Discord bot token for GPT council member |
| `COUNCIL_CHANNEL_ID` | Discord #ai-council channel ID (unset = no Discord posts) |

Optional Langfuse vars (`LANGFUSE_PUBLIC_KEY` / `LANGFUSE_SECRET_KEY` / `LANGFUSE_BASEURL`) — see TECHNICAL-GUIDE → Langfuse.

There are no model API keys. Each member's access is the sign-in of its CLI under the `aicouncil` user on Forge. The service strips its own secrets from the environment it gives those CLIs.

## Database (Supabase)

Cloud Postgres via Supabase free tier. The service on Forge is its only writer.

**Why still Supabase:** it holds the whole debate history and the older qualifier app reads the same project. With one service on one machine a local database would now work too; nothing has been migrated.

### Tables

**`council_sessions`** — One row per debate.

| Column | Type | Purpose |
|---|---|---|
| `id` | uuid (PK) | Session ID |
| `created_at` | timestamptz | When debate started (default: now()) |
| `question` | text NOT NULL | The original question |
| `status` | text NOT NULL | `pending`, `in_progress`, `completed`, `failed` |
| `members` | text NOT NULL | JSON array of participants, e.g. `["gemini","claude"]` |
| `synthesizer` | text | Which LLM produced the synthesis (rotated) |
| `synthesis` | text | Final synthesized answer (Round 3) |
| `total_duration_ms` | integer | Wall-clock time for entire debate |
| `facts` | text | Casey's facts to take as given, passed to every model as true (added 2026-12-02; null when none) |
| `mode` | text NOT NULL | `quick`, `standard` (default), `deep`, `forecast`, `premortem` (added 2026-12-02) |
| `triggered_by` | text NOT NULL | Source: `api`, `web` (`discord` appears only on rows from before the Discord trigger was retired 2026-08-22) |
| `discord_thread_id` | text | Discord thread ID if results were posted |
| `error` | text | Error message if status = `failed` |

**`council_rounds`** — One row per member per round.

| Column | Type | Purpose |
|---|---|---|
| `id` | uuid (PK) | Round entry ID |
| `session_id` | uuid NOT NULL (FK) | Parent session |
| `round_number` | integer NOT NULL | Fixed code per role: 0 premortem, 1 answer, 2 critique, 3 synthesis, 4 reflection, 5 assumption map, 6 frame, 7 fact check |
| `member` | text NOT NULL | `gemini`, `claude`, etc. |
| `role` | text NOT NULL | `premortem`, `answer`, `critique`, `synthesize`, `reflect`, `assumptions`, `frame`, `factcheck` |
| `prompt` | text NOT NULL | Full prompt sent to LLM (for reproducibility) |
| `response` | text NOT NULL | The LLM's response |
| `model_id` | text NOT NULL | Exact model ID used |
| `duration_ms` | integer NOT NULL | Time for this LLM call |
| `input_tokens` | integer | Input tokens used (nullable for old rows) |
| `output_tokens` | integer | Output tokens used (nullable for old rows) |
| `confidence` | integer | Member's self-reported calibrated confidence 0–10 (added 2026-05-26; nullable if parsing failed or role doesn't request confidence) |
| `created_at` | timestamptz | When this round completed (default: now()) |

**UNIQUE constraint:** `(session_id, round_number, member)` — one response per member per round per session.

## REST API

```
POST /council
  Body: { question: string, facts?: string, members?: string[], mode?: "quick" | "standard" | "deep" | "forecast" | "premortem" }
  Returns: { sessionId: string, status: "pending" }
  Triggers the orchestrate task. Returns immediately.

GET /council/:id
  Returns: Full session with all rounds, ordered by round_number + member.

GET /council
  Query: ?limit=20&offset=0&status=completed
  Returns: Paginated session list (metadata only, no rounds).

GET /health
  Returns: { status: "ok", uptime: number }
```

## Discord Integration

### Four Bot Accounts

Each LLM council member is a separate Discord bot with its own token, username, and avatar. They post in `#ai-council` as distinct users.

| Member | Bot Name | Token Env Var |
|---|---|---|
| Gemini | Gemini (Council) | `GEMINI_BOT_TOKEN` |
| Claude | Claude (Council) | `CLAUDE_BOT_TOKEN` |
| Grok | Grok (Council) | `GROK_BOT_TOKEN` |
| GPT | GPT (Council) | `GPT_BOT_TOKEN` |

**How posting works:** `postDiscord` in `src/lib/debate.ts` uses the Discord REST API (fetch + bot token) to post as the appropriate bot. No discord.js and no WebSocket. A failed post is logged and the debate continues.

**Thread pattern:** Round 1 answers create a new thread in `#ai-council` with the question as title. Round 2 and synthesis post as replies in that thread.

## Key Patterns

- **LLM client interface** — `llm-client.ts` exports one function: `generate(member, prompt, systemInstruction) → response`. Each member is one `case` that runs that vendor's CLI headless in an empty temp folder and parses its output.
- **Members are coding agents, so they are caged** — every CLI is started with its shell, file and MCP tools removed (flags differ per CLI; Gemini's are deny rules plus an after-the-fact audit of its event stream). Run `deploy/check-isolation.ts` after any CLI upgrade. Details and the one weak spot: TECHNICAL-GUIDE → Member isolation.
- **Debate runs in the service process** — `runDebate` in `src/lib/debate.ts`. Sequential by round, parallel within each round (`Promise.all`). No queue and no retry: a restart fails any debate in flight, and the service marks those failed at startup.
- **No personas** — LLMs use their natural reasoning style. The system prompt focuses on assertion discipline (admit uncertainty, cite sources, mark guesses as guesses), not character overlays. Cross-vendor diversity is the diversity source.
- **Batch responses only** — No streaming. Each LLM call returns a complete response. Discord posts happen after each round completes.
- **Message splitting** — Discord caps at 2000 chars. Split long responses at newline boundaries.
- **DB writes after each round** — The orchestrator writes to Supabase after each round. If a write fails, the debate continues. The database is for history, not orchestration state.
- **Chairman selection — rotation with recusal** — At the start of each debate, the orchestrator queries past completed sessions and picks the member with the lowest synthesizer count as chairman (random tie-break). For ≥3-member councils the chairman is **recused from the debate** — they only see the debate at synthesis time. The synthesizer field is written to `council_sessions` immediately at chairman selection (not at end), so rotation counts stay clean even if synthesis fails.
- **Anonymized peer review** — Round 2 prompts label peer answers as "Response A / B / C" with a per-reviewer-randomized mapping. Mappings are kept in orchestrator memory and annotated onto each critique when passed to the chairman so the chairman can decode the letter references. Identity anonymization is from arxiv 2510.07517 (96% identity-bias reduction).
- **Premortem round** — Before Round 1, each debater independently writes 3 specific ways their eventual answer could be wrong. Output is private (not shared with peers) and folds back into that debater's own Round 1 prompt. Stored as round 0 in the DB for inspection. Klein's premortem research: doubles risks identified.
- **Forced web search on Round 1** — Round 1 prompt explicitly instructs each debater to search the web for factual claims before answering. Closes the asymmetric-grounding gap where some models would search heavily and others would answer from training data alone.
- **Calibrated confidence + dispersion diagnostic** — Round 1 and Round 2 prompts require a `CONFIDENCE: <0-10>` line. The orchestrator parses these and stores them in `council_rounds.confidence`. After synthesis, the orchestrator computes mean + stddev across debaters for both rounds and posts a 🟢/🔴/🟡/⚪ flag to Discord (healthy / groupthink / mixed / insufficient data). Confidence levels themselves are noisy (LLM-stated confidence escalates 72.9% → 83% per arxiv 2505.19184); the diagnostic watches change in mean and dispersion, not absolute levels.
- **Token tracking** — Each call stores the CLI's reported `input_tokens` and `output_tokens` in `council_rounds`. These are whole agent-run totals, much larger than the old API figures. The web frontend's cost estimate only applies to rounds from before 2026-12-02.
- **Structured critique** — Round 2 prompts force each LLM to identify the single strongest and weakest claim in each opponent's anonymized answer, plus state position update + updated confidence — not vague agreement/disagreement.
- **Structured synthesis** — The chairman is prompted for a 5-section structured output: (1) what the council agrees on, (2) where the council clashes, (3) weakly evidenced claims, (4) recommendation OR explicit non-convergence flag, (5) confidence. The chairman is explicitly permitted to flag non-resolution over producing a forced verdict.

## Models

`src/lib/llm-client.ts` is the source of truth.

| Member | Model | Runs through | Plan |
|---|---|---|---|
| Gemini | `gemini-4-neon-high` | Antigravity CLI (`agy`) | Google AI Ultra |
| Claude | `claude-fable-5-2` | Claude Code CLI (`claude -p`) | Claude Max |
| Grok | `grok-4.7` | Grok Build CLI (`grok`) | SuperGrok |
| GPT | `gpt-6-astra` | Codex CLI (`codex exec`) | ChatGPT Pro |

All four search the web. Gemini moved from Argon to Neon on 2026-12-02 because Argon is not offered on the Antigravity plan.

**If a member stops working:** read `sudo journalctl -u aicouncil` on Forge. The usual causes are an expired sign-in, a plan limit, or a model id the CLI no longer lists (`grok models`, `agy models`, Codex's model list).

## Cost

- No per-token billing: debates draw on the four subscriptions. Each debate uses part of each plan's 5-hour and weekly limits.
- Not yet confirmed on the provider consoles that no metered charge lands (TECHNICAL-GUIDE → Billing).

## Conventions

- Never add `Co-Authored-By` lines to git commits
- A debate spends subscription allowance and posts to Discord; it is not a free smoke test
- Prefer editing existing files over creating new ones
- Always run `npm run build` to verify TypeScript compiles
- Technical docs are a blocking dependency — after every bug fix, config change, or gotcha, update `TECHNICAL-GUIDE.md` BEFORE moving to the next code task
- Keep USER-GUIDE.md current when user-facing behavior changes
- No model API keys anywhere in this project; members run on subscription CLI sign-ins
- Never run a member CLI without its isolation flags (a bare `codex exec` loads the user's connectors; a bare `grok -p` has a shell)

## Triggering Debates

There are 3 ways to start a debate:

| Method | How |
|---|---|
| **Claude Code (any project)** | `/council <question>` — global slash command at `~/.claude/commands/council.md` |
| **Web UI** | Visit `https://forge.tail3b3988.ts.net:8449` (tailnet only) and use the form |
| **curl / API** | `curl -X POST .../council -d '{"question":"..."}'` |

All methods hit the same `POST /council` REST endpoint. Results post to `#ai-council` on Discord and are viewable on the web frontend.

### Member Selection

By default all 4 members run. To select specific members:
- **Claude Code:** `/council @gemini @claude Is AI overhyped?` — `@member` tags are parsed and stripped from the question
- **Web UI:** Uncheck members in the form checkboxes
- **API:** Include `"members": ["gemini", "claude"]` in POST body
- **Discord:** retired 2026-08-22 — there is no Discord trigger to select members from

## Current State

- 4 LLMs: Gemini, Claude, Grok, GPT
- 4 rounds: premortem → independent → anonymized critique → chairman synthesis
- 4 Discord bot accounts in `#ai-council`
- One service on Forge (`aicouncil.service`), tailnet only; no Railway, no Trigger.dev
- Members on subscription CLIs, no metered API keys
- Supabase (Postgres) for session history
- Static web app (start debate + browse history)
- All models have web search enabled
- Token tracking per round (displayed on web frontend)
- Structured critique prompt (strongest/weakest claim format)
- Default `POST /council` uses all 4 members; `members` array can override
- Member selection: `@member` syntax in slash command, checkboxes in web UI
- Global Claude Code slash command: `/council` (works from any project)

## Future Ideas

- Usage controls — a cap on debates per day, since each one draws on plan limits
- Richer web app — side-by-side comparison, round navigation, cost dashboard
- Streaming for web app (not Discord)

## Known IDs

| Item | ID |
|---|---|
| #ai-council Channel | `1477745064745762928` |
| Owner (Casey) User ID | `330051108083073026` |
| Trigger.dev Project (retired, pending deletion) | `proj_apzdtbbbzumcfgyqcztp` |
