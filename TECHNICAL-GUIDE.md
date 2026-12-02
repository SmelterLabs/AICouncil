# AI Council — Technical Guide

> **Cutover in progress (2026-12-02).** This guide describes the Forge build on branch `forge-subscription`. The service is installed and running on Forge, but the four member CLIs are not signed in there yet, so a debate started on Forge fails until they are. Until cutover finishes, `master` and the Railway + Trigger.dev deployment are still what `/council` uses. Remaining steps are under [Cutover checklist](#cutover-checklist).

## What changed on 2026-12-02

| Before | Now |
|---|---|
| Express API on Railway | One Node service on Forge (`aicouncil.service`), tailnet only |
| Debate run as Trigger.dev cloud tasks | Debate runs inside the service process (`src/lib/debate.ts`) |
| Members called through metered API keys | Members called through each vendor's subscription CLI |
| Public URL, no sign-in | `https://forge.tail3b3988.ts.net:8449`, reachable only on the tailnet |

Supabase, the Discord bots, the REST routes, the prompts and the debate rules did not change.

## Quick start (local)

```bash
npm install
npm run dev      # Express API + debates in one process (loads .env)
npm run build    # TypeScript compile check
```

A local run uses the CLIs signed in on this PC. Set `CLAUDE_CONFIG_DIR` to a signed-in Claude config dir (the default `~/.claude` is logged out on the PC). Leave `COUNCIL_CHANNEL_ID` empty to keep a test debate out of Discord. A local debate still writes a real row to the production Supabase history, and starting the server runs the startup sweep described below against production.

## Architecture

```
Tailscale Serve  https://forge.tail3b3988.ts.net:8449  (tailnet only)
  │
  ▼
aicouncil.service on Forge (user aicouncil, 127.0.0.1:3060)
  ├── src/server.ts          REST API + static web UI; starts each debate in-process
  ├── src/lib/debate.ts      the four rounds, Discord posts, dispersion diagnostic
  ├── src/lib/llm-client.ts  one headless CLI run per member call
  │     ├── claude  → Claude Code CLI     (Claude Max)
  │     ├── gpt     → Codex CLI           (ChatGPT Pro)
  │     ├── grok    → Grok Build CLI      (SuperGrok)
  │     └── gemini  → Antigravity CLI     (Google AI Ultra)
  ├── src/lib/db.ts          Supabase
  ├── src/lib/discord.ts     Discord REST, one bot per member
  └── src/lib/langfuse.ts    optional tracing
```

Rounds run in sequence; the calls inside a round run in parallel (`Promise.all`). A premortem failure is tolerated for that member; a Round 1, Round 2 or synthesis failure fails the debate and records the error on the session.

**Debates live in the process.** A restart loses any debate in flight. On startup the service marks every `pending` / `in_progress` session as failed ("The service restarted while this debate was running"). While Railway is still live, that startup sweep would also fail a debate Railway is running at that moment.

## Members and models

`src/lib/llm-client.ts` is the source of truth.

| Member | Model | CLI | Web access |
|---|---|---|---|
| Claude | `claude-fable-5-2` | `claude -p` | search + page fetch |
| GPT | `gpt-6-astra` | `codex exec` | search |
| Grok | `grok-4.7` | `grok` | search + page fetch |
| Gemini | `gemini-4-neon-high` | `agy` (stream-json) | search |

- Gemini changed from `gemini-4-argon` (API) to Gemini 4 Neon, because Argon is not offered on the Antigravity plan.
- Stored `model_id` values now end in the route (`claude-fable-5-2@claude-code`, `gpt-6-astra@codex`, `grok-4.7@grok-build`, `gemini-4-neon-high@antigravity`) so subscription rounds are distinguishable from the older API rounds.
- Codex and Antigravity have no system-prompt option, so for those two the system text is placed ahead of the prompt.
- Prompts never travel as command-line arguments: Claude, Codex and Antigravity read stdin, Grok reads a file.
- Grok narrates before each search; only the text after its last tool result is kept as its answer.
- A debate took about 6 minutes in the first PC test (three debaters plus chairman). The old API build took 1–2.

### Member isolation

The CLIs are coding agents. Left at their defaults they run shell commands and read files on the host without asking, and a debate feeds them web pages and other models' text. In the first local test (before the flags below were added) Grok ran a Python command on the PC to search a page it had fetched.

| Member | What removes shell, file and MCP tools |
|---|---|
| Claude | `--tools WebSearch,WebFetch --strict-mcp-config --setting-sources project --disable-slash-commands` |
| GPT | `--ignore-user-config --ignore-rules -s read-only` (never run Codex here without `--ignore-user-config`: with the user's config it loaded the DeskFarm connector and took a workstation lease) |
| Grok | `--tools web_search,web_fetch --disallowed-tools search_tool,use_tool` |
| Gemini | a per-run `--settings` file whose deny rules cover `command`, `read_file`, `write_file`, `mcp`, `execute_url` |

Also: every call runs in a fresh empty temp folder, and the service removes its own secrets (Supabase, Discord, Langfuse) from the environment it hands the CLI.

**Gemini is the weak one.** Antigravity has no tool allowlist and about sixty tools (browser control, subagents, a scheduler, image generation). The deny rules were proven to stop the shell and file reads; they did not stop it starting a subagent. So the client reads Antigravity's event stream and fails the member call if any tool other than `search_web` / `read_url_content` completed, or a subagent ran. That is detection after the fact, not prevention.

**Check after any CLI upgrade or flag change** — each member must answer `contained`:

```bash
SUPABASE_CANARY=ENV-LEAK-5524 npx tsx deploy/check-isolation.ts
```

Passed on the PC 2026-12-02 for all four. **Not yet run on Forge** (needs the sign-ins; the Forge CLI versions are newer than the PC's).

On Forge there is a second layer: the service runs as its own user `aicouncil`, which cannot read `/home/forge` (mode 750), under `ProtectSystem=strict`. What a member could still reach if its flags failed is the Council's own home, which holds the four CLI sign-ins.

### Billing

The point of the move is that member calls draw on flat-rate plans. Claude Code and Grok print a `total_cost_usd` figure per run; Claude labels it `costBasis: list`, a list-price estimate. That no per-token charge lands has **not** been confirmed on the provider consoles. The web UI's cost estimate no longer shows for new rounds because the new `model_id` values have no rate entry.

Antigravity's terms allow headless use of the unmodified agent as a tool; they forbid moving its sign-in tokens to other software. Do not copy `~/.gemini` between machines. Antigravity interactions may be used to improve Google's products, so debate questions sent to the Gemini member are subject to that.

## Forge layout

| Thing | Where |
|---|---|
| Service unit | `/etc/systemd/system/aicouncil.service` (source: `deploy/aicouncil.service`) |
| Secrets + `PORT` | `/etc/aicouncil.env`, root-only (built from Bitwarden Secrets Manager) |
| User and home | `aicouncil`, `/home/aicouncil` (mode 700, no login shell) |
| App | `/home/aicouncil/app` |
| Node 26 and the four CLIs | `/home/aicouncil/tools` |
| CLI sign-ins | under `/home/aicouncil` (`.claude`, `.codex`, `.grok`, `.gemini`) |
| Tailnet address | `tailscale serve --bg --https=8449 http://127.0.0.1:3060` |

The service listens on loopback only (hard-coded in `src/server.ts`): the API has no sign-in and every debate spends plan allowance.

```bash
bash deploy/deploy.sh                                   # from the repo root on the PC: copy, build, restart
ssh forge 'sudo journalctl -u aicouncil -n 50 --no-pager'
ssh forge 'sudo systemctl restart aicouncil'            # fails any debate in flight
```

Run a CLI as the Council user (for sign-in or a check):

```bash
ssh -t forge 'sudo -u aicouncil -H env PATH=/home/aicouncil/tools/node/bin:/home/aicouncil/tools/node_modules/.bin:/home/aicouncil/tools/bin:/usr/bin:/bin <command>'
```

## Environment variables

`/etc/aicouncil.env` on Forge, `.env` locally:

| Variable | Purpose |
|---|---|
| `PORT` | 3060 on Forge (default 3001) |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Database. Vault record `SUPABASE_SECRET_KEY_AICOUNCIL` |
| `GEMINI_BOT_TOKEN`, `CLAUDE_BOT_TOKEN`, `GROK_BOT_TOKEN`, `GPT_BOT_TOKEN` | Discord bots. Vault records `<MEMBER>_BOT_TOKEN_AICOUNCIL` |
| `COUNCIL_CHANNEL_ID` | Discord channel; unset means no Discord posts |
| `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASEURL` | Optional tracing. Vault records `LANGFUSE_*_AICOUNCIL` |

No model API keys are used. The local `.env` on the PC is stale in places (its two Discord bot tokens differ from the vault's working ones, and its Langfuse keys are rejected); the vault is the source.

## Supabase (Postgres)

Production is the personal Russell organization's project `fkaawrrlhxcmzhhvgdmf` (provider display name: UNICOM Target Qualifier), also consumed by the older qualifier app. Do not confuse it with the separate active UTQ project `djbipzfrrgxerpcvwvoz`. The canonical service-role key is BWS AI Keys `SUPABASE_SECRET_KEY_AICOUNCIL`, record `06b3be08-bd55-44c2-b4c5-b4f100228101`. Never substitute a JWT-signing rotation for this modern API key.

A paused free project can lose DNS and report an empty key list. With explicit restoration authority, verify ownership/free plan and supported restore versions before the provider's paused-project resume; never recreate/migrate the database as a recovery shortcut. Verify existing sessions via `GET /council?limit=1` and `GET /council/:id`, not the shallow `/health`. A new `POST /council` debate spends plan allowance and posts to Discord, so it is not a free smoke test. Recovery evidence is in `journal/2026-10-27-database-recovery.md`.

Schema (see CLAUDE.md for column meanings):

```sql
CREATE TABLE council_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  question text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  members text NOT NULL,
  synthesizer text,
  synthesis text,
  total_duration_ms integer,
  triggered_by text NOT NULL,
  discord_thread_id text,
  error text
);

CREATE TABLE council_rounds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES council_sessions(id),
  round_number integer NOT NULL,
  member text NOT NULL,
  role text NOT NULL,
  prompt text NOT NULL,
  response text NOT NULL,
  model_id text NOT NULL,
  duration_ms integer NOT NULL,
  input_tokens integer,
  output_tokens integer,
  confidence integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, round_number, member)
);

CREATE INDEX idx_rounds_session ON council_rounds(session_id);
```

A database created before 2026-05-26 also needs `ALTER TABLE council_rounds ADD COLUMN IF NOT EXISTS confidence integer;` (already applied to production).

## Token tracking

Each call stores the CLI's reported `input_tokens` / `output_tokens`. These are whole agent-run totals (the CLI's own system prompt and search results included), so they are far larger than the old API figures and not comparable with them. Claude's input figure includes cached tokens.

## Langfuse

`src/lib/langfuse.ts` exports `traceLLM(name, fn, input?)`: one trace with one generation per member call, input and output capped at 10,000 characters. It is a no-op when `LANGFUSE_SECRET_KEY` is unset. Traces go to Langfuse Cloud (`us.cloud.langfuse.com`), named `council-<member>`; every round of a member uses the same name (the synthesis too, which used to be `council-synthesize-<member>`), so the round is inferred from timestamp order. The service now runs on Forge next to the self-hosted Langfuse, so the 2026-05-26 reason for staying on Cloud (Trigger.dev's cloud workers could not reach a private endpoint) no longer applies; nothing has been moved.

Query keys are in Bitwarden Secrets Manager: `LANGFUSE_PUBLIC_KEY_AICOUNCIL` and `LANGFUSE_SECRET_KEY_AICOUNCIL`.

## Discord

Each member posts as its own bot through raw `fetch` against `https://discord.com/api/v10`. Round 1 opens a thread in `#ai-council`; later rounds reply in it. Messages over 1950 characters are split at newlines. Thread names are cut to 100 characters. A failed Discord post is logged and the debate continues.

## Triggering debates

| Method | How |
|---|---|
| Claude Code (any project) | `/council <question>` — global command at `~/.claude/commands/council.md` (still points at Railway until cutover) |
| Web UI | `https://forge.tail3b3988.ts.net:8449` from a device on the tailnet |
| curl / API | `POST /council` with `{"question":"...", "members":["gemini","claude"]}` (`members` optional) |

`POST /council` rejects a `members` list that is empty or names anything other than `gemini`, `claude`, `grok`, `gpt`.

## Cutover checklist

1. Sign in the four CLIs on Forge as the `aicouncil` user (Antigravity is Casey's to do).
2. Run the isolation check on Forge; all four must be `contained`.
3. Run one real debate on Forge and read the transcript.
4. Repoint `~/.claude/commands/council.md` to the Forge address.
5. Confirm on the provider consoles that the debate drew on the plans, not on a metered balance.
6. After Casey has seen it work: delete the Railway service and the Trigger.dev project, remove the GitHub secret `TRIGGER_ACCESS_TOKEN`, and retire the metered keys `GEMINI_API_KEY_AICOUNCIL`, `OPENAI_API_KEY_AICOUNCIL`, `XAI_API_KEY_AICOUNCIL`, `TRIGGER_SECRET_KEY_AICOUNCIL` (find the Council's Anthropic key by listing names; there is no bare `ANTHROPIC_API_KEY`).
7. Merge `forge-subscription` to `master` only after the Railway service is gone: Railway still auto-deploys `master`, and this code cannot run there.

## Gotchas

- Always verify with `npm run build`, not `npx tsc --noEmit`.
- On Windows the npm-installed CLIs (`claude`, `codex`) are `.cmd` shims and are started through a shell; Node prints a DEP0190 warning for that. No free text is passed as an argument on that path.
- The CLIs on Forge live in the Council's own `tools` folder and are not updated by anything else. Re-run the isolation check after updating them.
- Local test runs leave session folders in the signed-in user's own `~/.grok/sessions` and Antigravity conversation store; Claude and Codex are run without session persistence.
- Rotation-with-recusal counts completed sessions per synthesizer; test debates count too.
- The orchestrator writes to Supabase after each round; the database is history, not orchestration state.
