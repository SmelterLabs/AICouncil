# 2026-12-02 — Off Railway onto Forge, members onto subscription CLIs

Casey asked to move AI Council off Railway to Forge and to run every member on a subscription instead of a metered API key. Work is on branch `forge-subscription`, uncommitted. `master`, Railway and Trigger.dev were not touched and still serve `/council`.

## Done

- Model layer rewritten (`src/lib/llm-client.ts`): each member is one headless run of its vendor CLI (Claude Code, Codex, Grok Build, Antigravity). No model API keys or SDKs remain.
- Trigger.dev removed: the debate runs in the service process (`src/lib/debate.ts`, was `src/trigger/council/orchestrate.ts` plus the synthesize and post-discord tasks). The service marks interrupted debates failed at startup.
- One full debate ran on the PC with Discord off: session `60612739-fb38-4bf4-9548-657a82a6427b`, completed in 350 s, Grok as chairman. It is a real row in the production history. It ran before the isolation flags below existed.
- Forge: user `aicouncil`, Node 26 and the four CLIs under `/home/aicouncil/tools`, `/etc/aicouncil.env` from the vault, `aicouncil.service` running on `127.0.0.1:3060`, Tailscale Serve on `https://forge.tail3b3988.ts.net:8449` (tailnet only). Health and history read back through that address.
- Docs rewritten for the new shape (TECHNICAL-GUIDE, USER-GUIDE, CLAUDE.md), each with a cutover banner.

## Found along the way

- A bare `codex exec` loads the user's Codex config. In the first probe it loaded the DeskFarm connector, took the lease on Shared Workstation b164cd and read a Chrome window; its key press and release were refused by approval policy. Fixed with `--ignore-user-config`.
- A bare `grok -p` runs with every tool and `bypassPermissions`. In the test debate Grok, as chairman, ran one Python command on the PC to search a web page it had fetched (read-only, its own cache file). Fixed with `--tools web_search,web_fetch --disallowed-tools search_tool,use_tool`.
- Antigravity's `--sandbox` flag did not stop it running a shell command or reading a file. Deny rules in a `--settings` file do. It has no tool allowlist; with the deny rules in place it still started a subagent. The client now fails a Gemini call whose event stream shows any tool besides web search, or a subagent. One probe that asked it to start a subagent, schedule a task and generate an image hung and was killed after 300 s; what it did before that was not established.
- After the flags: all four members answered `contained` to `deploy/check-isolation.ts` on the PC.
- The PC's `.env` is stale: its two Discord bot tokens differ from the vault's (the vault's four all authenticate) and its Langfuse keys are rejected.

## Not done

- No CLI is signed in on Forge (Casey: logins in the morning). Nothing on Forge has run a member call, so the isolation check, Codex's sandbox under the systemd unit, and a full debate are all unproven there.
- Billing not confirmed on the provider consoles.
- `/council` not repointed. Railway, Trigger.dev, the GitHub secret and the metered keys not removed. Branch not committed or merged.
