// Smoke check: one small call per member through the real client.
import { generate } from "../src/lib/llm-client";

const SYSTEM = "You are a debater. Be concise. End your reply with the line CONFIDENCE: <0-10>.";
const PROMPT =
  "Search the web, then answer in two sentences: what is the current LTS release line of Node.js? Cite the page you used.";

(async () => {
  const members = (process.argv.slice(2).length ? process.argv.slice(2) : ["claude", "gpt", "grok", "gemini"]) as any[];
  const results = await Promise.allSettled(members.map((m) => generate(m, PROMPT, SYSTEM)));
  results.forEach((r, i) => {
    console.log(`\n=== ${members[i]}`);
    if (r.status === "rejected") return console.log("FAILED:", String(r.reason).slice(0, 1200));
    const v = r.value;
    console.log(v.modelId, `${Math.round(v.durationMs / 1000)}s`, "in", v.inputTokens, "out", v.outputTokens);
    console.log(v.response.slice(0, 900));
  });
})();
