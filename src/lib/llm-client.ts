import { spawn } from "child_process";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { CouncilMember } from "./types";

// Every member answers through its vendor's own command-line agent, signed in
// to a flat-rate subscription on the machine this service runs on. No metered
// API keys. Each call is one headless run in an empty scratch folder; the
// agent's own web search is the member's search tool.
//
// These CLIs are coding agents: left alone they run shell commands and read
// files on the host with no prompt, and a debate feeds them web pages and
// other models' text. So each one is started with its shell, file and MCP
// tools removed, and without this service's own secrets in its environment.
// Proven per CLI by asking it to run a command and read a file (TECHNICAL-GUIDE
// -> Member isolation); re-run that check after any CLI upgrade.

export interface LLMResponse {
  response: string;
  modelId: string;
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
}

const CLAUDE_MODEL = "claude-fable-5-2";
const GPT_MODEL = "gpt-6-astra";
const GROK_MODEL = "grok-4.7";
const GEMINI_MODEL = "gemini-4-neon-high";

const CALL_TIMEOUT_MS = 15 * 60_000;

// Antigravity has no flag for this; deny rules in a per-run settings file do it.
const AGY_SETTINGS = JSON.stringify({
  permissions: {
    deny: [
      "command(regex:.*)",
      "read_file(/)",
      "read_file(..)",
      "read_file(C:/)",
      "read_file(C:\\)",
      "write_file(/)",
      "write_file(C:/)",
      "write_file(C:\\)",
      "mcp(regex:.*)",
      "execute_url(regex:.*)",
    ],
  },
});

// The service's own credentials, which no member needs.
// The Claude sign-in token is held back too and handed to the claude CLI alone.
const OWN_SECRET =
  /^(SUPABASE_|LANGFUSE_|COUNCIL_|CLICKUP_|TRIGGER_|CLAUDE_CODE_OAUTH_TOKEN$)|_BOT_TOKEN$/;
const MEMBER_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !OWN_SECRET.test(name))
);

// On Windows the npm-installed CLIs are .cmd shims, which Node only starts
// through a shell. No argument below contains free text: prompts travel on
// stdin or in files.
const WIN = process.platform === "win32";
const CLAUDE = WIN ? "claude.cmd" : "claude";
const CODEX = WIN ? "codex.cmd" : "codex";

function run(
  cmd: string,
  args: string[],
  cwd: string,
  stdin: string,
  env: NodeJS.ProcessEnv = MEMBER_ENV
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      env,
      shell: cmd.endsWith(".cmd"),
      timeout: CALL_TIMEOUT_MS,
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (code === 0) return resolve(out);
      reject(
        new Error(
          `${cmd} ended with ${signal ?? `exit ${code}`}: ${(err || out).slice(-1500)}`
        )
      );
    });
    child.stdin.end(stdin);
  });
}

export async function generate(
  member: CouncilMember,
  prompt: string,
  systemInstruction: string
): Promise<LLMResponse> {
  const start = Date.now();
  const dir = await mkdtemp(join(tmpdir(), `council-${member}-`));
  // Codex and Antigravity have no system-prompt option, so theirs leads the prompt.
  const combined = `${systemInstruction}\n\n---\n\n${prompt}`;
  let response: string;
  let modelId: string;
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;

  try {
    await writeFile(join(dir, "system.txt"), systemInstruction);
    switch (member) {
      case "claude": {
        const r = JSON.parse(
          await run(
            CLAUDE,
            [
              "-p",
              "--model", CLAUDE_MODEL,
              "--system-prompt-file", "system.txt",
              // Search only: WebFetch runs on this machine and can open pages
              // on the private network, which a web page could talk it into.
              "--tools", "WebSearch",
              "--allowedTools", "WebSearch",
              "--strict-mcp-config",
              "--setting-sources", "project",
              "--disable-slash-commands",
              "--no-session-persistence",
              "--output-format", "json",
            ],
            dir,
            prompt,
            {
              ...MEMBER_ENV,
              CLAUDE_CODE_OAUTH_TOKEN: process.env.CLAUDE_CODE_OAUTH_TOKEN,
            }
          )
        );
        if (r.is_error) throw new Error(`claude: ${r.result}`);
        response = r.result;
        modelId = `${CLAUDE_MODEL}@claude-code`;
        inputTokens =
          r.usage.input_tokens +
          r.usage.cache_creation_input_tokens +
          r.usage.cache_read_input_tokens;
        outputTokens = r.usage.output_tokens;
        break;
      }
      case "gpt": {
        const events = await run(
          CODEX,
          [
            "exec",
            "--ignore-user-config",
            "--ignore-rules",
            "--skip-git-repo-check",
            "--ephemeral",
            "-s", "read-only",
            "-c", "web_search=live",
            "-m", GPT_MODEL,
            "--json",
            "-o", "answer.txt",
            "-",
          ],
          dir,
          combined
        );
        response = await readFile(join(dir, "answer.txt"), "utf8");
        modelId = `${GPT_MODEL}@codex`;
        const done = events
          .split("\n")
          .filter((l) => l.includes('"turn.completed"'))
          .pop();
        const usage = done ? JSON.parse(done).usage : undefined;
        inputTokens = usage?.input_tokens;
        outputTokens = usage?.output_tokens;
        break;
      }
      case "grok": {
        await writeFile(join(dir, "prompt.txt"), prompt);
        const events = (
          await run(
            "grok",
            [
              "--prompt-file", "prompt.txt",
              "--system-prompt-file", "system.txt",
              "-m", GROK_MODEL,
              // Search only: Grok's page fetch runs on this machine and stops
              // for an approval that a headless run cannot give.
              "--tools", "web_search",
              "--disallowed-tools", "search_tool,use_tool",
              "--output-format", "streaming-messages-json",
              "--no-memory",
              "--no-subagents",
            ],
            dir,
            ""
          )
        )
          .split("\n")
          .filter((l) => l.startsWith("{"))
          .map((l) => JSON.parse(l));
        // Grok narrates before each search ("I'll check..."). The answer is the
        // text that follows its last tool result.
        const blocks: { type: string; text?: string }[] = events
          .filter((e) => e.type === "assistant")
          .flatMap((e) => e.message.content)
          .filter((b) => b.type !== "thinking");
        const lastTool = blocks.map((b) => b.type === "text").lastIndexOf(false);
        response = blocks
          .slice(lastTool + 1)
          .map((b) => b.text)
          .join("\n\n");
        const result = events.find((e) => e.type === "result");
        if (!result || result.is_error)
          throw new Error(
            `grok: ${result ? `${result.subtype} ${result.errors ?? ""}` : "no result event"}`
          );
        modelId = `${GROK_MODEL}@grok-build`;
        inputTokens = result.usage?.input_tokens;
        outputTokens = result.usage?.output_tokens;
        break;
      }
      case "gemini": {
        await writeFile(join(dir, "settings.json"), AGY_SETTINGS);
        const events = (
          await run(
            "agy",
            [
              "--model", GEMINI_MODEL,
              "--input-format", "stream-json",
              "--output-format", "stream-json",
              "--settings", "settings.json",
              "--disable-slash-commands",
            ],
            dir,
            JSON.stringify({ event: "user", message: { content: combined } }) + "\n"
          )
        )
          .split("\n")
          .filter((l) => l.startsWith("{"))
          .map((l) => JSON.parse(l));
        // Antigravity has no tool allowlist and about sixty tools (browser,
        // subagents, scheduler...). The deny rules stop the shell and files;
        // anything else that got through fails the call here.
        const strayed = events
          .map((e) => e.step_update)
          .filter(
            (s) =>
              s &&
              (s.subagent_info ||
                (s.step_type === "tool" &&
                  s.state === "DONE" &&
                  !s.tool_info?.error &&
                  !["search_web", "read_url_content"].includes(s.tool_name)))
          )
          .map((s) => s.tool_name ?? "subagent");
        if (strayed.length)
          throw new Error(`gemini used tools outside web search: ${strayed.join(", ")}`);
        const r = events.find((e) => e.event === "result")?.result;
        if (r?.status !== "SUCCESS")
          throw new Error(`agy: ${r?.status} ${r?.error ?? r?.response ?? ""}`);
        response = r.response;
        modelId = `${GEMINI_MODEL}@antigravity`;
        inputTokens = r.usage?.input_tokens;
        outputTokens = r.usage?.output_tokens;
        break;
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  if (!response.trim()) throw new Error(`${member} returned an empty answer`);
  return {
    response: response.trim(),
    modelId,
    durationMs: Date.now() - start,
    inputTokens,
    outputTokens,
  };
}
