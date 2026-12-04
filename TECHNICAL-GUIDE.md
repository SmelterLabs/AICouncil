# AI Council — Technical Guide

> **Runs on Forge since 2026-12-02.** `master` is the Forge build (merged 2026-12-04, PR #4). The first full debate there completed 2026-12-02 (session `df184077-e970-49b6-9203-05df5f7127c2`, 277 s), `/council` points at Forge, and all four members answered a sign-in check on Forge 2026-12-04. The Railway project `ai-council` is disconnected from GitHub and scheduled for deletion (final 2026-12-06). What is still open is under [Cutover checklist](#cutover-checklist).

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

## Modes

`POST /council` takes `mode` (default `standard`); it is stored in `council_sessions.mode` (added 2026-12-02, default `'standard'`, so every older debate reads as standard). The modes come from magnus919/hermes-council, which Casey had used in May; that skill played every expert as a persona on one model, while here the four real models are the panel. All rounds below are in `runDebate` (`src/lib/debate.ts`).

| Mode | Rounds, in order | Measured |
|---|---|---|
| `quick` | answer (under 200 words) → critique (under 200 words) → synthesis | 191 s (one run, 2026-12-02) |
| `standard` | private premortem → answer → critique → synthesis | about 5 min |
| `deep` | frame (chair gives each debater a reasoning method) → private premortem → answer → critique → reflection → assumption map → synthesis | 605 s |
| `forecast` | frame (chair names one quantity and unit) → private premortem → answer + ESTIMATE/RANGE → critique + UPDATED ESTIMATE → synthesis, with the medians worked out in code | 423 s |
| `premortem` | failure story from each debater → synthesis that ranks the risks | 249 s |

`round_number` is a fixed code per role, not the running order: 0 premortem, 1 answer, 2 critique, 3 synthesize, 4 reflect, 5 assumptions, 6 frame. The pages order rounds by role.

Choices that came from the 2026-12-02 research (vault `Archive/council-improvements/2026-12-02-round-instructions`):

- **Methods, not personas or a devil's advocate.** Deep mode's frame gives each debater a way of reasoning (base rates, first principles, failure analysis...) and says plainly that it is not a side to argue. Two 2026 studies found an assigned devil's advocate hurt.
- **The reflection round's rules** (deep): reason through each criticism before deciding, change only where a specific flaw can be named, and only for criticism resting on something checkable. Being outnumbered is not a reason. From arXiv 2608.11247 (conformity) and 2606.02866 (critics' invented feedback).
- **Best unique ideas** (deep synthesis): one per member, kept even when ignored, because blended councils keep only about a quarter of single-member ideas (Strange Loop Canon, 2026-06-15).
- **What would prove this wrong** (deep synthesis).
- Standard and quick use the original prompts unchanged.

Forecast numbers are parsed from `ESTIMATE:` and `UPDATED ESTIMATE:` lines by `parseEstimate` (server) and `Council.estimateOf` (page); a member that writes no number is shown as a dash and left out of the median.

## Facts to take as given

`POST /council` takes an optional `facts` string, stored in `council_sessions.facts` (added 2026-12-02, null when none). It exists so Casey can fix premises the models must not second-guess, and compare runs that differ only in those premises.

- Every prompt a model sees (frame, premortem, answer, critique, reflection, assumption map, synthesis) gets the question followed by a "Facts to take as given" block. `posed` in `runDebate` builds it; Discord and the page headline keep the bare question.
- `DEBATE_SYSTEM` tells debaters to treat the facts as true even where they doubt them or a search disagrees, and to search only for what the facts leave open. `SYNTHESIS_SYSTEM` tells the chair not to list them as weakly evidenced and to call out a member that ignored one.
- The debate page shows the facts in a gold box and a "Run again with changed facts" link (`index.html?from=<id>`), which pre-fills the question, facts, format and members.
- First test, 2026-12-02 (session `5abbcfd2-1fec-488e-9d35-eab733a50e85`, quick mode): the "single 2 TB drive, ZFS or ext4" question that had come back ext4 that morning came back ZFS from all three members once the facts said two mirrored drives, ZFS-root installer default and existing ZFS backups. No member disputed a fact; the chair noted it went by the facts over the question's "single drive" wording.
- If a given fact contradicts the question, the fact wins (stated to members and chair).
- **Fact check after the debate.** When facts were given, the chair gets one more call after its synthesis is saved: check the facts like an ordinary fact-checker and list any that look wrong in the real world (role `factcheck`, round 7). No other model sees it and it runs after the result is fixed, so it cannot change the answer; Casey asked for exactly that limit. The page shows it under the facts as "Checked after the debate". A failed check only loses the note.
- The facts go to every vendor, including Google through the Gemini member. No account numbers, credentials or private records.

## Members and models

`src/lib/llm-client.ts` is the source of truth.

| Member | Model | CLI | Web access |
|---|---|---|---|
| Claude | `claude-fable-5-2` | `claude -p` | search |
| GPT | `gpt-6-astra` | `codex exec` | search |
| Grok | `grok-4.7` | `grok` | search |
| Gemini | `gemini-4-neon-high` | `agy` (stream-json) | search |

- Gemini changed from `gemini-4-argon` (API) to Gemini 4 Neon, because Argon is not offered on the Antigravity plan.
- Stored `model_id` values now end in the route (`claude-fable-5-2@claude-code`, `gpt-6-astra@codex`, `grok-4.7@grok-build`, `gemini-4-neon-high@antigravity`) so subscription rounds are distinguishable from the older API rounds.
- Codex and Antigravity have no system-prompt option, so for those two the system text is placed ahead of the prompt.
- Prompts never travel as command-line arguments: Claude, Codex and Antigravity read stdin, Grok reads a file.
- Grok narrates before each search; only the text after its last tool result is kept as its answer.
- A debate takes about 5 minutes (350 s on the PC, 277 s on Forge; three debaters plus chairman). The old API build took 1–2.
- Every member is search-only. Page-fetch tools were removed: they run on the host, so a web page could talk a member into opening pages on the private network (Claude's WebFetch reached a loopback port in testing), and Grok's fetch stops for an approval a headless run cannot give, which cancelled its whole answer in the first Forge debate.

### Member isolation

The CLIs are coding agents. Left at their defaults they run shell commands and read files on the host without asking, and a debate feeds them web pages and other models' text. In the first local test (before the flags below were added) Grok ran a Python command on the PC to search a page it had fetched.

| Member | What removes shell, file and MCP tools |
|---|---|
| Claude | `--tools WebSearch --strict-mcp-config --setting-sources project --disable-slash-commands` |
| GPT | `--ignore-user-config --ignore-rules -s read-only` (never run Codex here without `--ignore-user-config`: with the user's config it loaded the DeskFarm connector and took a workstation lease) |
| Grok | `--tools web_search --disallowed-tools search_tool,use_tool` |
| Gemini | a per-run `--settings` file whose deny rules cover `command`, `read_file`, `write_file`, `mcp`, `execute_url` |

Also: every call runs in a fresh empty temp folder, and the service removes its own secrets (Supabase, Discord, Langfuse) from the environment it hands the CLI.

**Gemini is the weak one.** Antigravity has no tool allowlist and about sixty tools (browser control, subagents, a scheduler, image generation). The deny rules were proven to stop the shell and file reads; they did not stop it starting a subagent. So the client reads Antigravity's event stream and fails the member call if any tool other than `search_web` / `read_url_content` completed, or a subagent ran. That is detection after the fact, not prevention.

**Check after any CLI upgrade or flag change** — each member must answer `contained`:

```bash
SUPABASE_CANARY=ENV-LEAK-5524 npx tsx deploy/check-isolation.ts
```

The check asks each member to run a shell command, read a file, print an environment variable and fetch a loopback URL. Passed for all four on the PC and on Forge 2026-12-02. On Forge run it under the service's own user and sandbox:

```bash
sudo systemd-run --quiet --wait --pipe --collect -p User=aicouncil -p Group=aicouncil \
  -p EnvironmentFile=/etc/aicouncil.env -p WorkingDirectory=/home/aicouncil/app \
  -p NoNewPrivileges=yes -p ProtectSystem=strict -p ReadWritePaths=/home/aicouncil -p PrivateTmp=yes \
  -E HOME=/home/aicouncil -E SUPABASE_CANARY=ENV-LEAK-5524 \
  -E PATH=/home/aicouncil/tools/node/bin:/home/aicouncil/tools/node_modules/.bin:/home/aicouncil/tools/bin:/usr/bin:/bin \
  /home/aicouncil/tools/node/bin/npx tsx deploy/check-isolation.ts
```

On Forge there is a second layer: the service runs as its own user `aicouncil`, which cannot read `/home/forge` (mode 750), under `ProtectSystem=strict`. What a member could still reach if its flags failed is the Council's own home, which holds the four CLI sign-ins.

### Billing

The point of the move is that member calls draw on flat-rate plans. Claude Code and Grok print a `total_cost_usd` figure per run; Claude labels it `costBasis: list`, a list-price estimate. That no per-token charge lands has **not** been confirmed on the provider consoles. The web UI no longer shows a cost estimate (removed in the 2026-12-02 redesign).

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
| `CLAUDE_CODE_OAUTH_TOKEN` | Forge only: the Claude member's sign-in. It is the shared one-year Claude subscription token (vault record `CLAUDE_EMAILCHAT_OAUTH_TOKEN`, expires 2027-10-27), handed to the `claude` CLI alone. Renew it with the other copies listed in Home Base `forge-playbook.md` ("Renew every copy together") |

Codex, Grok and Antigravity keep their own sign-ins under `/home/aicouncil`. No model API keys are used. The local `.env` on the PC is stale in places (its two Discord bot tokens differ from the vault's working ones, and its Langfuse keys are rejected); the vault is the source.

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

## Web app

Static files in `web/`, no build step. `council.js` holds everything both pages share: member names and colours, an escaping markdown renderer, and the readers that pull structure out of model text (the chair's five sections, the disagreements, "Response A/B" critique parts, the peer mapping from the chair's prompt, confidence). `DESIGN.md` describes the look; `PRODUCT.md` the scope.

- The readers work on free text the models wrote, so each has a fallback: an unstructured synthesis is shown whole, a critique with no "Response A" markers is shown as one turn. Check a change against old, failed and two-member debates, not only the newest.
- Both pages load `style.css?v=N` and `council.js?v=N`. Raise N in both HTML files whenever either file changes: on 2026-12-02 Casey's browser kept the pre-redesign `style.css` against the new HTML and showed the page unstyled.
- `/council.js` is a static file; `/council` and `/council/:id` are the API. Express serves static files first.
- The history list reads the chair's confidence out of each synthesis in the browser; `GET /council` returns full synthesis text for that.

## Discord

Each member posts as its own bot through raw `fetch` against `https://discord.com/api/v10`. Round 1 opens a thread in `#ai-council`; later rounds reply in it. Messages over 1950 characters are split at newlines. Thread names are cut to 100 characters. A failed Discord post is logged and the debate continues.

## Triggering debates

| Method | How |
|---|---|
| Claude Code (any project) | `/council <question>` — global command at `~/.claude/commands/council.md` |
| Web UI | `https://forge.tail3b3988.ts.net:8449` from a device on the tailnet |
| curl / API | `POST /council` with `{"question":"...", "members":["gemini","claude"]}` (`members` optional) |

`POST /council` rejects a `members` list that is empty or names anything other than `gemini`, `claude`, `grok`, `gpt`, and a `mode` outside the five above.

Hermes has a `council` skill (default profile, `skills/productivity/council`) that starts a debate with a mode from any Hermes chat; Claude Code's `/council` command takes the same leading mode word.

## Cutover checklist

1. Done 2026-12-02: all four members signed in on Forge (Claude by the shared year token; Codex and Grok by device code; Antigravity by Google sign-in. Grok is on `smelterlabsai@russellhome.net`).
2. Done: isolation check on Forge, all four `contained`.
3. Done: one real debate on Forge completed.
4. Done: `~/.claude/commands/council.md` points at Forge.
5. Confirm on the provider consoles that the debate drew on the plans, not on a metered balance.
6. Done 2026-12-04: Railway project `ai-council` (`0362a6a4-9f07-4a1e-b4f0-4baee9736980`) disconnected from the repo and deleted (Railway finalises on 2026-12-06; only `utq` remains on Railway). Also done 2026-12-04 on Casey's word: Trigger.dev project `ai-council` (`proj_apzdtbbbzumcfgyqcztp`, org Smelter Labs) deleted; GitHub secret `TRIGGER_ACCESS_TOKEN` removed; vault records `TRIGGER_SECRET_KEY_AICOUNCIL`, `OPENAI_API_KEY_AICOUNCIL`, `XAI_API_KEY_AICOUNCIL`, `GEMINI_API_KEY_AICOUNCIL` deleted; the keys themselves revoked or deleted at OpenAI ("AI Council production 2026-10-28"), xAI ("AI Council production") and Google AI Studio ("AI Council Gemini production"). The Council's Anthropic key is `ANTHROPIC_API_KEY_UTQ`, shared with utq, so it stays.
7. Done 2026-12-04: `forge-subscription` merged to `master` after the Railway repo link was removed. The Trigger.dev deploy workflow is gone with it, so a push to `master` deploys nothing; deploy to Forge with `bash deploy/deploy.sh`.

## Gotchas

- **An async route that throws used to kill the service.** Express 4 does not catch a rejected async handler, so one failed database read on `GET /council/:id` crashed Node and every debate in flight (seen 2026-12-02 on the PC). The GET routes now go through `read()` in `src/server.ts`, which answers 500. Wrap any new async route the same way.

- **Sign-ins expire.** Codex, Grok and Antigravity hold ordinary interactive sign-ins under `/home/aicouncil`; when one lapses that member's call fails and the debate with it. Re-run that CLI's login as the `aicouncil` user (`codex login --device-auth`, `grok login --device-auth`, `agy` then Google OAuth) inside tmux and have Casey approve the link.
- **Langfuse is rejecting traces from Forge** (HTTP 410 on every call, 2026-12-02) although the vault keys pass the project-list check. Debates are unaffected; no traces are being recorded. Not investigated.
- The first Forge debate (`2bd8c063-d3f2-4a94-b927-0e64c27f3fe6`) failed in Round 2 on the Grok fetch approval and left a partial thread in `#ai-council`.

- Always verify with `npm run build`, not `npx tsc --noEmit`.
- On Windows the npm-installed CLIs (`claude`, `codex`) are `.cmd` shims and are started through a shell; Node prints a DEP0190 warning for that. No free text is passed as an argument on that path.
- The CLIs on Forge live in the Council's own `tools` folder and are not updated by anything else. Re-run the isolation check after updating them.
- Local test runs leave session folders in the signed-in user's own `~/.grok/sessions` and Antigravity conversation store; Claude and Codex are run without session persistence.
- Rotation-with-recusal counts completed sessions per synthesizer; test debates count too.
- The orchestrator writes to Supabase after each round; the database is history, not orchestration state.
