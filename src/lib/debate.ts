import { getChairmanCounts, insertRound, updateSession } from "./db";
import {
  createThread,
  getBotToken,
  postToChannel,
  postToThread,
} from "./discord";
import { traceLLM } from "./langfuse";
import { generate, LLMResponse } from "./llm-client";
import { CouncilMember, CouncilMode, RoundRole } from "./types";

const DEBATE_SYSTEM = `You are participating in a multi-model debate. Several AI models with different training will independently answer this question, then critique each other's answers, then a chairman (a different model that did not participate in the debate) will synthesize.

Your job is to be useful, not to win. Disagree when you have reason to. Concede when you don't. The synthesis benefits more from one well-supported claim than from many assertions.

Critical: distinguish what you know from what you're guessing. If the question references something you don't have direct knowledge of — a specific file path, a user's local configuration, a repo you can't verify exists, a price you can't confirm, a recent event you can't look up — say so. Mark uncertain claims as uncertain. Do not invent specifics to sound authoritative.

When you make a factual claim, cite a source if you can. When you reason from your training, say "based on my training data" rather than asserting it as fact.

Be concise. Use plain language.

The question and the facts are handled differently. The question, including anything the asker claims or assumes in it, gets your normal method: check what you can, mark guesses as guesses, and say so if a premise in it looks wrong. A separate "Facts to take as given" section, when there is one, is different: those are the premises the asker has fixed for this debate. They may not be true in the wider world, but for this debate they are settled. Reason from them; do not dispute them, re-verify them, water them down or hedge against them, even if a search result disagrees. If a given fact contradicts the question, the fact wins. Search only for what the facts leave open, and keep applying your normal method to everything else.`;

const SYNTHESIS_SYSTEM = `You are the chairman of a debate between several AI models. You did not participate in the debate. Your job is to produce a structured synthesis — a map of what the council established, what it failed to establish, and what should be trusted from the debate.

Treat each member's claims with skepticism. A confidently-asserted claim is not evidence — citation, reasoning, and concession patterns are evidence. If a claim was asserted without grounding and never challenged by peers, mark it as weakly supported.

If the debate did not actually resolve the question — for example because every member relied on assertion rather than verifiable evidence, or because key facts are user-specific and were not accessible to the council — say so explicitly rather than producing a forced answer. A flagged non-resolution is more useful than a confident wrong verdict.

Bring your own perspective through the synthesis structure, not by inserting an additional debate position.

The question and the facts are handled differently. Claims made inside the question get your normal scrutiny. A separate "Facts to take as given" section holds the premises the asker fixed for this debate: do not list them as weakly evidenced or challenge them, and judge the members on how well they reasoned from them. If a given fact contradicts the question, the fact wins. If a member ignored or disputed a given fact, say so. Members should still have scrutinized everything outside those facts.`;

function ask(member: CouncilMember, prompt: string, system: string) {
  return traceLLM(
    `council-${member}`,
    () => generate(member, prompt, system),
    prompt
  );
}

// Post one round result to #ai-council as that member's bot. The first post of
// a debate opens the thread. Discord is a mirror, not the record: a failed post
// is logged and the debate carries on.
async function postDiscord(
  channelId: string,
  threadId: string | undefined,
  member: CouncilMember,
  heading: string,
  content: string,
  question: string
): Promise<string | undefined> {
  try {
    const token = getBotToken(member);
    if (!threadId) {
      const messageId = await postToChannel(
        channelId,
        `**Council Debate**\n> ${question}`,
        token
      );
      threadId = await createThread(
        channelId,
        messageId,
        `Council: ${question}`,
        token
      );
    }
    await postToThread(threadId, `**${heading}**\n\n${content}`, token);
  } catch (error) {
    console.error(`Discord post failed (${member}, ${heading}):`, error);
  }
  return threadId;
}

function label(member: string): string {
  return member.charAt(0).toUpperCase() + member.slice(1);
}

// Shuffle array (Fisher-Yates). Used to randomize per-reviewer presentation order
// in Round 2 — addresses LLM-as-judge position bias (60-75% magnitude across the literature).
function shuffleArray<T>(array: T[]): T[] {
  const a = [...array];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Extract calibrated confidence (0–10) from a model response.
// Matches "CONFIDENCE: N" or "UPDATED CONFIDENCE: N" (case-insensitive).
// Returns null if no valid confidence value is present.
function parseConfidence(text: string): number | null {
  const match = text.match(/(?:UPDATED\s+)?CONFIDENCE:\s*(\d{1,2})/i);
  if (!match) return null;
  const n = parseInt(match[1], 10);
  if (isNaN(n) || n < 0 || n > 10) return null;
  return n;
}

// Extract only the PREMORTEM 1/2/3 lines from a model response. Some models
// over-complete the premortem call by also drafting a full answer; this
// sanitizer bounds the leakage into Round 1 by keeping ONLY the premortem
// lines. If no premortem lines match, returns empty string (the orchestrator
// treats empty premortem as graceful degradation, not a failure).
function sanitizePremortem(text: string): string {
  if (!text) return "";
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  for (const line of lines) {
    if (/^\s*(?:\*\*)?PREMORTEM\s+[123]\s*(?:\*\*)?\s*:/i.test(line)) {
      kept.push(line.trim());
    }
  }
  return kept.join("\n");
}

// Compute the confidence dispersion diagnostic. Mirrors the Hermes-Council
// design: compares pre-critique (Round 1) vs post-critique (Round 2) mean +
// dispersion across debaters. Healthy debate surfaces doubt (mean drops,
// dispersion holds or widens). Groupthink shows the opposite (mean rises,
// dispersion narrows — members anchored to a confident voice instead of
// evaluating on merit). Casey's recent failure (Gemini revising toward
// Claude's hallucinated answer) is the canonical groupthink pattern.
interface DispersionDiagnostic {
  flag: "healthy" | "mixed" | "groupthink" | "insufficient";
  emoji: string;
  description: string;
  r1Mean: number;
  r2Mean: number;
  r1Stddev: number;
  r2Stddev: number;
  r1Count: number;
  r2Count: number;
}

function computeStats(values: number[]): { mean: number; stddev: number } {
  if (values.length === 0) return { mean: 0, stddev: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance =
    values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
  return { mean, stddev: Math.sqrt(variance) };
}

function computeDispersionDiagnostic(
  r1Values: number[],
  r2Values: number[]
): DispersionDiagnostic {
  const r1 = computeStats(r1Values);
  const r2 = computeStats(r2Values);

  if (r1Values.length < 2 || r2Values.length < 2) {
    return {
      flag: "insufficient",
      emoji: "⚪",
      description:
        "Insufficient confidence data for diagnostic (need ≥2 confidence readings per round).",
      r1Mean: r1.mean,
      r2Mean: r2.mean,
      r1Stddev: r1.stddev,
      r2Stddev: r2.stddev,
      r1Count: r1Values.length,
      r2Count: r2Values.length,
    };
  }

  const meanDelta = r2.mean - r1.mean;
  const stddevDelta = r2.stddev - r1.stddev;

  // 🟢 Healthy: mean dropped + dispersion held or widened.
  if (meanDelta < -0.1 && stddevDelta >= -0.2) {
    return {
      flag: "healthy",
      emoji: "🟢",
      description:
        "Healthy debate — peer review surfaced doubt and members did not converge prematurely.",
      r1Mean: r1.mean,
      r2Mean: r2.mean,
      r1Stddev: r1.stddev,
      r2Stddev: r2.stddev,
      r1Count: r1Values.length,
      r2Count: r2Values.length,
    };
  }

  // 🔴 Groupthink warning: mean rose AND dispersion narrowed.
  if (meanDelta > 0.1 && stddevDelta < -0.3) {
    return {
      flag: "groupthink",
      emoji: "🔴",
      description:
        "Possible groupthink — confidence rose AND dispersion narrowed. Members may have anchored to a confident voice rather than evaluated on merit. Treat the verdict with extra skepticism.",
      r1Mean: r1.mean,
      r2Mean: r2.mean,
      r1Stddev: r1.stddev,
      r2Stddev: r2.stddev,
      r1Count: r1Values.length,
      r2Count: r2Values.length,
    };
  }

  // 🟡 Mixed signal
  return {
    flag: "mixed",
    emoji: "🟡",
    description:
      "Mixed signal — debate did not cleanly converge or fail. Treat the verdict with normal caution.",
    r1Mean: r1.mean,
    r2Mean: r2.mean,
    r1Stddev: r1.stddev,
    r2Stddev: r2.stddev,
    r1Count: r1Values.length,
    r2Count: r2Values.length,
  };
}

function formatDiagnosticForDiscord(d: DispersionDiagnostic): string {
  return `${d.emoji} **Debate Health Diagnostic**\n\n${d.description}\n\nRound 1 (initial): mean **${d.r1Mean.toFixed(1)}**, spread **±${d.r1Stddev.toFixed(1)}** (n=${d.r1Count})\nRound 2 (post-critique): mean **${d.r2Mean.toFixed(1)}**, spread **±${d.r2Stddev.toFixed(1)}** (n=${d.r2Count})`;
}

// Pick a chairman via rotation-with-recusal. Counts past completed sessions
// where each candidate served as synthesizer; picks the candidate with the
// lowest count to keep chairman duty evenly distributed. Random tie-breaker.
async function pickChairman(
  members: CouncilMember[]
): Promise<CouncilMember> {
  if (members.length === 1) return members[0];
  const counts = await getChairmanCounts(members);
  const minCount = Math.min(...members.map((m) => counts[m] ?? 0));
  const candidates = members.filter((m) => (counts[m] ?? 0) === minCount);
  return candidates[Math.floor(Math.random() * candidates.length)];
}

// Shared formats. Each mode adds to these; see TECHNICAL-GUIDE -> Modes.
const BRIEF = "Keep the answer under 200 words: the recommendation first, then the two or three reasons that matter most.";

const FRAME_SYSTEM = `You are the chairman of a multi-model debate. You will not debate; you will synthesize at the end. In this call you only set up the debate, in the exact format asked. Do not answer the question. If the question comes with facts to take as given, set the debate up on the basis that they are true.`;

const STRUCTURES: Record<CouncilMode, (quantity: string) => string> = {
  standard: () => `1. **What the council agrees on** — points multiple members converged on independently in Round 1, before peer review. These are high-confidence signals.
2. **Where the council clashes** — genuine disagreements that survived Round 2. Present both sides with their reasoning. Do not pick a winner here.
3. **Weakly evidenced claims** — assertions any member made that were not grounded (no citation, no reasoning, no verification mechanism). Flag confident hallucinations.
4. **Recommendation** — your best read of the answer, OR a flag that the debate did not resolve. If the latter, explain why and what would be needed to resolve.
5. **Confidence** — your stated confidence in the recommendation, on a 0-10 scale.`,
  quick: () => STRUCTURES.standard(""),
  deep: () => `1. **What the council agrees on** — points several members reached independently in their opening answers.
2. **Where the council clashes** — disagreements still standing after the reflections. Present both sides with their reasoning. Do not pick a winner here.
3. **Best unique ideas** — for each member, the strongest idea that only that member raised. Keep these even when the others ignored them: they are what a blended answer usually loses.
4. **Weakly evidenced claims** — assertions that were not grounded. Flag confident hallucinations.
5. **Assumptions behind each position** — from the assumption maps: what would have to be true for each main position to be right, and which of those assumptions is weakest.
6. **Recommendation** — your best read of the answer, OR a flag that the debate did not resolve, with what would be needed to resolve it.
7. **What would prove this wrong** — the specific facts or signals that, if they turn up, mean the recommendation should be dropped.
8. **Confidence** — your stated confidence in the recommendation, on a 0-10 scale.`,
  forecast: (quantity) => `1. **What the council agrees on** — points several members reached independently.
2. **Where the council clashes** — disagreements that survived the critiques, with each side's reasoning.
3. **Weakly evidenced claims** — assertions that were not grounded, especially numbers without a source.
4. **Recommendation** — your forecast of ${quantity}: one number and an 80% range, then the reasoning. Treat the members' estimates as evidence, not as a vote, and say where you depart from their median and why.
5. **Confidence** — your stated confidence in the forecast, on a 0-10 scale.`,
  premortem: () => `1. **Failure modes most members raised** — ranked by how many members raised each.
2. **Failure modes only one member raised** — keep every one; a lone warning is often the one that matters.
3. **Early warning signs** — what to watch, and roughly when it would show up.
4. **Recommendation** — the changes to the plan that best guard against the top risks, OR a flag that the plan itself should be reconsidered.
5. **Confidence** — your confidence, 0-10, that the plan succeeds once those changes are made.`,
};

// "ESTIMATE: 35" / "UPDATED ESTIMATE: $1,200". Null when the member gave none.
function parseEstimate(text: string, updated: boolean): number | null {
  const re = updated
    ? /UPDATED\s+ESTIMATE\W{0,4}\s*[$€£]?\s*(-?[\d,]*\.?\d+)/i
    : /(?:^|\n)[\s*#>_-]*ESTIMATE\W{0,4}\s*[$€£]?\s*(-?[\d,]*\.?\d+)/i;
  const m = text.match(re);
  return m ? Number(m[1].replace(/,/g, "")) : null;
}

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

export async function runDebate(
  sessionId: string,
  question: string,
  members: CouncilMember[],
  mode: CouncilMode,
  facts: string | null
): Promise<void> {
  const startTime = Date.now();
  // What every model sees as "the question": Casey's facts ride along, marked
  // as true. Discord and the page keep the bare question as the headline.
  const posed = facts
    ? `${question}\n\nFacts to take as given (premises fixed by the asker for this debate: reason from them and do not dispute them; if one contradicts the question, the fact wins; everything else above gets your normal scrutiny):\n${facts}`
    : question;
  const channelId = process.env.COUNCIL_CHANNEL_ID;
  let threadId: string | undefined;

  // Store one model call, and mirror it to Discord when it has a heading.
  const record = async (
    round: number,
    member: CouncilMember,
    role: RoundRole,
    prompt: string,
    out: LLMResponse,
    heading: string | null,
    confidence: number | null
  ) => {
    await insertRound(sessionId, round, member, role, prompt, out.response, out.modelId, out.durationMs, out.inputTokens, out.outputTokens, confidence);
    if (!channelId || !heading) return;
    const opened = !threadId;
    threadId = await postDiscord(channelId, threadId, member, heading, out.response, question);
    if (opened && threadId) await updateSession(sessionId, { discordThreadId: threadId });
  };

  try {
    await updateSession(sessionId, { status: "in_progress" });

    // ── Chairman: rotation with recusal ──
    // ≥3 members: the chairman sits out and the others debate. 2: both debate,
    // one also synthesizes. 1: that member answers and synthesizes.
    const chairman = await pickChairman(members);
    const debaters: CouncilMember[] =
      members.length >= 3 ? members.filter((m) => m !== chairman) : members;
    await updateSession(sessionId, { synthesizer: chairman });

    // ── Frame (deep, forecast): the chairman sets the debate up ──
    // deep: one analytical method per debater, the research-backed version of
    // hermes-council's composed personas. forecast: the one quantity everyone
    // estimates, so the numbers can be compared.
    const lenses: Record<string, string> = {};
    let quantity = "the main quantity the question asks about";
    if (mode === "deep" || mode === "forecast") {
      const framePrompt =
        mode === "deep"
          ? `Question: ${posed}\n\nGive each debater a different analytical method suited to this question, for example base rates and the outside view, first principles, failure analysis, cost and benefit, the view of the people affected, or historical analogy. A method is a way of reasoning, not a character and not an assigned side: every debater must still give their own honest best answer. Do not make anyone a devil's advocate.\n\nThe debaters are: ${debaters.join(", ")}.\n\nOutput exactly one line per debater and nothing else:\n${debaters.map((m) => `LENS ${m}: <method name> — <one sentence on how to apply it to this question>`).join("\n")}`
          : `Question: ${posed}\n\nName the single quantity the debaters should each estimate, so their numbers can be compared: a probability in percent for a yes/no question, otherwise a number with its unit. Make it specific (what, by when, measured how).\n\nOutput exactly one line and nothing else:\nQUANTITY: <the quantity, including its unit>`;
      const frame = await ask(chairman, framePrompt, FRAME_SYSTEM);
      await record(6, chairman, "frame", framePrompt, frame, null, null);
      for (const m of debaters) {
        const line = frame.response.match(new RegExp(`LENS\\W*${m}\\W*:\\s*(.+)`, "i"));
        if (line) lenses[m] = line[1].replace(/\*+/g, "").trim();
      }
      const q = frame.response.match(/QUANTITY\W*:\s*(.+)/i);
      if (q) quantity = q[1].replace(/\*+/g, "").trim();
    }

    const transcript: string[] = [];
    let r1Confidences: number[] = [];
    let r2Confidences: number[] = [];

    if (mode === "premortem") {
      // ── Premortem mode: a failure catalog and nothing else ──
      const failurePrompt = `Decision or plan: ${posed}\n\nAssume this was carried out and, a year from now, it has failed badly. Search the web for anything that makes a failure more or less likely. Then write the history of how it failed.\n\nFormat:\n\nFAILURE STORY:\n<one paragraph: the chain of events and the assumption that turned out wrong>\n\nFAILURE MODES:\n<3 to 5 bullets, each a specific way it fails, not "it might not work">\n\nEARLY WARNING SIGNS:\n<2 or 3 bullets: what would show up first, and roughly when>`;
      const outs = await Promise.all(debaters.map((m) => ask(m, failurePrompt, DEBATE_SYSTEM)));
      for (let i = 0; i < debaters.length; i++) {
        await record(0, debaters[i], "premortem", failurePrompt, outs[i], `Premortem — ${label(debaters[i])}`, null);
        transcript.push(`--- ${label(debaters[i])} (failure story) ---\n${outs[i].response}`);
      }
    } else {
      // ── Premortem (private to each debater; not in quick mode) ──
      // Each debater lists ways its own eventual answer could be wrong; the lines
      // fold back into its own Round 1 prompt only. Big-Muddy (arxiv 2508.01545):
      // 99.2% positional escalation in symmetric peer setups without one.
      const premortems: Record<string, string> = {};
      if (mode !== "quick") {
        const premortemPrompt = `Question: ${posed}\n\nThis is the PREMORTEM phase. Your only job in this call is to list 3 specific, distinct ways your eventual answer to this question could be wrong. You will write the actual answer in a SEPARATE call after this one — not now.\n\nImagine you have already answered the question, and a year from now you discover the answer was meaningfully wrong. What are 3 specific, distinct ways it could have been wrong?\n\nOutput EXACTLY three lines, in this exact format, with NO preamble, NO answer, NO analysis, NO web search:\n\nPREMORTEM 1: <one sentence, concrete: "I might have assumed X when actually Y", not "I might be wrong">\nPREMORTEM 2: <one sentence, concrete and distinct from #1>\nPREMORTEM 3: <one sentence, concrete and distinct from #1 and #2>\n\nDo NOT write your answer to the original question here. Do NOT search the web. Do NOT add summary, conclusion, or any content beyond the three PREMORTEM lines. The actual answer is a separate call after this one.`;
        const premortemSystem = `You are in the PREMORTEM phase of a multi-model debate. Your ONLY output is 3 PREMORTEM lines in the exact format specified — nothing else.\n\nCritical: do NOT draft the answer in this call. Do NOT search the web. Do NOT write any content beyond the three PREMORTEM lines. You will produce your actual answer in a separate call after this one. Over-producing here breaks the protocol — the premortem must precede position-taking, not co-occur with it.`;
        const settled = await Promise.allSettled(debaters.map((m) => ask(m, premortemPrompt, premortemSystem)));
        for (let i = 0; i < debaters.length; i++) {
          const s = settled[i];
          if (s.status === "rejected") {
            // A missing premortem only costs that member its private notes.
            console.error(`Premortem failed for ${debaters[i]}:`, s.reason);
            continue;
          }
          // Only the PREMORTEM lines go forward; the raw reply is kept as evidence.
          premortems[debaters[i]] = sanitizePremortem(s.value.response);
          await record(0, debaters[i], "premortem", premortemPrompt, s.value, null, null);
        }
      }

      // ── Round 1: independent answers ──
      const estimateFormat =
        mode === "forecast"
          ? `\n\nESTIMATE: <your single best estimate of ${quantity}, as a number>\nRANGE: <low> to <high> (you are 80% sure the true value is inside)`
          : "";
      const r1Prompts: Record<string, string> = {};
      const r1 = await Promise.all(
        debaters.map((m) => {
          const lens = lenses[m] ? `Your analytical method for this debate: ${lenses[m]}. Use it to reach your own honest answer; it is a way of reasoning, not a side to argue.\n\n` : "";
          const premortem = premortems[m] ? `Your private premortem (your own reflections on how you might be wrong — not shared with other models):\n${premortems[m]}\n\n` : "";
          r1Prompts[m] = `Question: ${posed}\n\n${lens}${premortem}Before answering, search the web for any factual claims you intend to make. Do not answer from training data alone unless you have verified the question does not reference current or user-specific information.${mode === "quick" ? `\n\n${BRIEF}` : ""}\n\nProvide your independent answer in this exact format:\n\nANSWER:\n<your answer — matter of fact, concise, no pontification>\n\nCONFIDENCE: <integer 0-10, your calibrated confidence in your answer>${estimateFormat}\n\nEVIDENCE THAT WOULD CHANGE MY ANSWER:\n<one specific piece of evidence that, if true, would shift your answer>`;
          return ask(m, r1Prompts[m], DEBATE_SYSTEM);
        })
      );
      const r1Text: Record<string, string> = {};
      for (let i = 0; i < debaters.length; i++) {
        const m = debaters[i];
        r1Text[m] = r1[i].response;
        await record(1, m, "answer", r1Prompts[m], r1[i], `Round 1 — ${label(m)}`, parseConfidence(r1[i].response));
        transcript.push(`--- Round 1 — ${label(m)} (answer${lenses[m] ? `; method: ${lenses[m]}` : ""}) ---\n${r1[i].response}`);
      }

      // ── Round 2: anonymized critique, order shuffled per reviewer ──
      // Identity anonymization: 96% identity-bias reduction (arxiv 2510.07517).
      const r2Text: Record<string, string> = {};
      const letters: Record<string, Record<string, string>> = {}; // reviewer -> { A: peer }
      const note = (m: string) =>
        `(Note for synthesizer: ${m} saw peers as ${Object.entries(letters[m]).map(([l, p]) => `${l}=${p}`).join(", ")})`;
      if (debaters.length >= 2) {
        const r2Prompts: Record<string, string> = {};
        const r2 = await Promise.all(
          debaters.map((m) => {
            const peers = shuffleArray(debaters.filter((p) => p !== m));
            letters[m] = Object.fromEntries(peers.map((p, i) => ["ABCD"[i], p]));
            const others = peers.map((p, i) => `Response ${"ABCD"[i]}:\n${r1Text[p]}`).join("\n\n");
            const estimate = mode === "forecast" ? `\nUPDATED ESTIMATE: <your estimate of ${quantity} now>\nUPDATED RANGE: <low> to <high>` : "";
            r2Prompts[m] = `Original question: ${posed}\n\nYour Round 1 answer:\n${r1Text[m]}\n\nOther participants' answers (anonymized — model identities are hidden to reduce identity bias):\n${others}\n\nFor each other participant's answer:\n1. Identify their single strongest claim and briefly say why it's strong.\n2. Identify their single weakest claim and explain why it's wrong or unsupported.\n3. If their answer changes your position on anything, state what you'd revise and why.\n\nReference responses by their letter (e.g., "Response A's strongest claim is..."). Be concise. No preamble.${mode === "quick" ? " Keep the whole critique under 200 words." : ""}\n\nAfter your critique, state your updated confidence in your Round 1 answer:\n\nUPDATED CONFIDENCE: <integer 0-10, your confidence in your Round 1 answer after seeing the others>${estimate}`;
            return ask(m, r2Prompts[m], DEBATE_SYSTEM);
          })
        );
        for (let i = 0; i < debaters.length; i++) {
          const m = debaters[i];
          r2Text[m] = r2[i].response;
          await record(2, m, "critique", r2Prompts[m], r2[i], `Round 2 — ${label(m)} (Critique)`, parseConfidence(r2[i].response));
          transcript.push(`--- Round 2 — ${label(m)} (critique) ---\n${note(m)}\n${r2[i].response}`);
        }
        r1Confidences = debaters.map((m) => parseConfidence(r1Text[m])).filter((v): v is number => v !== null);
        r2Confidences = debaters.map((m) => parseConfidence(r2Text[m])).filter((v): v is number => v !== null);
      }

      // ── Deep: reflection, then assumption maps ──
      if (mode === "deep" && debaters.length >= 2) {
        // Each member reads the critiques of its own answer. The rules for
        // changing position come from the 2026 conformity and critique studies:
        // reason before deciding, change only for a nameable flaw, and only
        // for criticism that rests on something checkable.
        const reflectPrompts: Record<string, string> = {};
        const reflect = await Promise.all(
          debaters.map((m) => {
            const critiques = debaters
              .filter((c) => c !== m)
              .map((c) => {
                const mine = Object.entries(letters[c]).find(([, p]) => p === m)?.[0];
                return `--- A critique by another participant (in it, your answer is Response ${mine}; other letters are other participants) ---\n${r2Text[c]}`;
              })
              .join("\n\n");
            reflectPrompts[m] = `Original question: ${posed}\n\nYour opening answer:\n${r1Text[m]}\n\nThe other participants have critiqued every answer, including yours:\n\n${critiques}\n\nReflect before deciding anything:\n1. Reason through each criticism of your answer. Change your position only where you can name the specific flaw it exposes, and only for criticism that rests on something checkable: a source, a figure, a concrete counterexample. Being outnumbered is not a reason to change.\n2. Say what the other answers had that yours was missing, if anything.\n3. Say what you still disagree with, and what evidence would settle each disagreement.\n\nFormat:\n\nREVISED ANSWER:\n<your answer now, or "Unchanged" and one line on why>\n\nWHAT CHANGED AND WHY:\n<each change and the flaw that forced it, or "Nothing">\n\nSTILL DISAGREE:\n<each remaining disagreement and what would settle it>\n\nCONFIDENCE: <integer 0-10>`;
            return ask(m, reflectPrompts[m], DEBATE_SYSTEM);
          })
        );
        for (let i = 0; i < debaters.length; i++) {
          const m = debaters[i];
          await record(4, m, "reflect", reflectPrompts[m], reflect[i], `Reflection — ${label(m)}`, parseConfidence(reflect[i].response));
          transcript.push(`--- Reflection — ${label(m)} ---\n${reflect[i].response}`);
        }

        const mapPrompts: Record<string, string> = {};
        const maps = await Promise.all(
          debaters.map((m) => {
            const others = Object.entries(letters[m]).map(([l, p]) => `Response ${l}:\n${r1Text[p]}`).join("\n\n");
            mapPrompts[m] = `Original question: ${posed}\n\nYour opening answer:\n${r1Text[m]}\n\nThe other opening answers:\n${others}\n\nDo not argue for your answer here. Map the assumptions instead.\n\nFormat:\n\nWHAT WOULD HAVE TO BE TRUE:\n<for each other response, by letter: what would have to be true for it to be the right answer, and what evidence is missing to know>\n\nMY ANSWER'S OWN RISK:\n<the risk your answer carries that the others do not>\n\nTHE SIGNAL I WOULD WATCH:\n<the one fact or metric that would tell you your answer is wrong>`;
            return ask(m, mapPrompts[m], DEBATE_SYSTEM);
          })
        );
        for (let i = 0; i < debaters.length; i++) {
          const m = debaters[i];
          await record(5, m, "assumptions", mapPrompts[m], maps[i], `Assumption map — ${label(m)}`, null);
          transcript.push(`--- Assumption map — ${label(m)} ---\n${note(m)}\n${maps[i].response}`);
        }
      }

      // ── Forecast: the members' numbers, worked out here rather than by a model ──
      if (mode === "forecast") {
        const rows = debaters.map((m) => ({ m, before: parseEstimate(r1Text[m], false), after: r2Text[m] ? parseEstimate(r2Text[m], true) : null }));
        const before = rows.map((r) => r.before).filter((v): v is number => v !== null);
        const after = rows.map((r) => r.after ?? r.before).filter((v): v is number => v !== null);
        transcript.push(
          `--- The members' estimates of ${quantity} ---\n${rows.map((r) => `${label(r.m)}: ${r.before ?? "none"} before critiques, ${r.after ?? "no update"} after`).join("\n")}\n` +
            (before.length ? `Median before critiques: ${median(before)}. Median after: ${after.length ? median(after) : "n/a"}. Spread after: ${after.length ? `${Math.min(...after)} to ${Math.max(...after)}` : "n/a"}.` : "No member gave a usable estimate.")
        );
      }
    }

    // ── Synthesis: the chairman (who sat out) maps what the council established ──
    const synthesisPrompt = `Original question: ${posed}\n\nBelow is the full debate transcript:\n\n${transcript.join("\n\n")}\n\nProduce the synthesis in this structure:\n\n${STRUCTURES[mode](quantity)}\n`;
    const synthesis = await ask(chairman, synthesisPrompt, SYNTHESIS_SYSTEM);
    await record(3, chairman, "synthesize", synthesisPrompt, synthesis, `Round 3 — ${label(chairman)} (Synthesis)`, parseConfidence(synthesis.response));

    // ── Fact check: only after the synthesis is saved, so it cannot shape the
    // result. Casey wants to hear about a fact he got wrong by mistake without
    // the debate ever weighing it. A failed check costs only the note.
    if (facts) {
      const checkPrompt = `The debate below is finished and its result is final. Nothing you write here changes it, and no other model will see it.\n\nThe asker gave these as facts to take as given:\n${facts}\n\nNow check them as an ordinary fact-checker would. Search the web where it helps. For each fact that looks wrong or doubtful in the real world, give one line: the fact, what seems to be true instead, and the source. Facts about the asker's own situation that you cannot check are fine; skip them. If none look wrong, reply with exactly: None of the given facts look wrong.`;
      await ask(chairman, checkPrompt, DEBATE_SYSTEM.split("\n\nThe question and the facts are handled differently.")[0])
        .then((check) => record(7, chairman, "factcheck", checkPrompt, check, null, null))
        .catch((error) => console.error(`Fact check failed for ${sessionId}:`, error));
    }

    // ── Confidence dispersion diagnostic (needs a critique round) ──
    if (channelId && threadId && mode !== "premortem") {
      const diagnostic = computeDispersionDiagnostic(r1Confidences, r2Confidences);
      await postDiscord(channelId, threadId, chairman, `Round 3 — ${label(chairman)} (Synthesis)`, formatDiagnosticForDiscord(diagnostic), question);
    }

    await updateSession(sessionId, {
      status: "completed",
      synthesizer: chairman,
      synthesis: synthesis.response,
      totalDurationMs: Date.now() - startTime,
    });
  } catch (error) {
    await updateSession(sessionId, {
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}
