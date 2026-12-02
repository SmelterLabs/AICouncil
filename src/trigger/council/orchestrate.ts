import { batch, task, tasks } from "@trigger.dev/sdk/v3";
import { getChairmanCounts, getSession, insertRound, updateSession } from "../../lib/db";
import {
  computeDispersionDiagnostic,
  formatDiagnosticForDiscord,
  parseConfidence,
  recoverPeerMapping,
  sanitizePremortem,
} from "../../lib/debate-health";
import { CouncilMember, CouncilRound } from "../../lib/types";
import { callGemini } from "./call-gemini";
import { callClaude } from "./call-claude";
import { callGrok } from "./call-grok";
import { callGpt } from "./call-gpt";
import { postDiscord } from "./post-discord";
import { synthesize } from "./synthesize";

interface OrchestratePayload {
  sessionId: string;
  question: string;
  members: CouncilMember[];
}

const DEBATE_SYSTEM = `You are participating in a multi-model debate. Several AI models with different training will independently answer this question, then critique each other's answers, then a chairman (a different model that did not participate in the debate) will synthesize.

Your job is to be useful, not to win. Disagree when you have reason to. Concede when you don't. The synthesis benefits more from one well-supported claim than from many assertions.

Critical: distinguish what you know from what you're guessing. If the question references something you don't have direct knowledge of — a specific file path, a user's local configuration, a repo you can't verify exists, a price you can't confirm, a recent event you can't look up — say so. Mark uncertain claims as uncertain. Do not invent specifics to sound authoritative.

When you make a factual claim, cite a source if you can. When you reason from your training, say "based on my training data" rather than asserting it as fact.

Be concise. Use plain language.`;

const TASK_MAP = {
  gemini: callGemini,
  claude: callClaude,
  grok: callGrok,
  gpt: callGpt,
} as const;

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

export const orchestrate = task({
  id: "council-orchestrate",
  maxDuration: 900,
  retry: {
    maxAttempts: 3,
    factor: 2,
    minTimeoutInMs: 2_000,
    maxTimeoutInMs: 30_000,
  },
  run: async (payload: OrchestratePayload, { ctx }) => {
    const { sessionId, question, members } = payload;
    const startTime = Date.now();
    const channelId = process.env.COUNCIL_CHANNEL_ID;

    try {
      const existing = await getSession(sessionId);
      if (!existing) throw new Error(`Session ${sessionId} not found`);
      if (existing.status === "completed" && existing.synthesis) {
        return {
          sessionId,
          status: "completed" as const,
          totalDurationMs: existing.total_duration_ms ?? 0,
        };
      }

      const stored = new Map<string, CouncilRound>();
      for (const round of existing.rounds) {
        stored.set(`${round.round_number}:${round.member}`, round);
      }
      const row = (roundNumber: number, member: string) =>
        stored.get(`${roundNumber}:${member}`);

      await updateSession(sessionId, { status: "in_progress", error: "" });

      // ── Pick chairman (rotation-with-recusal) ──
      // For ≥3 members: chairman is recused from the debate; the other members debate.
      // For 2 members: both debate; one synthesizes (no recusal possible — too few voices).
      // For 1 member: degenerate — that member answers and synthesizes themself.
      // A retry reuses the chairman already written on the session.
      let chairman: CouncilMember;
      if (
        existing.synthesizer &&
        members.includes(existing.synthesizer as CouncilMember)
      ) {
        chairman = existing.synthesizer as CouncilMember;
      } else {
        chairman = await pickChairman(members);
        await updateSession(sessionId, { synthesizer: chairman });
      }
      const debaters: CouncilMember[] =
        members.length >= 3 ? members.filter((m) => m !== chairman) : members;

      let threadId: string | undefined = existing.discord_thread_id ?? undefined;

      async function postRound(
        round: number,
        member: CouncilMember,
        content: string
      ) {
        if (!channelId) return;
        if (round !== 1 && !threadId) return;
        const discordResult = await tasks.triggerAndWait("council-post-discord", {
          round,
          member,
          content,
          sessionQuestion: question,
          channelId,
          threadId,
        });
        if (discordResult.ok) {
          const discordOutput = discordResult.output as { threadId?: string };
          if (discordOutput.threadId) threadId = discordOutput.threadId;
        }
      }

      // ── Round 0: Premortem (private to each debater) ──
      // Each debater independently imagines their eventual answer is wrong and
      // catalogs ways it could be. Output is NOT shared with peers — it folds
      // back into that debater's own Round 1 prompt as private context.
      // Klein's research: doubles risks identified, +30% failure-identification.
      // Big-Muddy (arxiv 2508.01545): 99.2% positional-commitment escalation in
      // symmetric peer setups WITHOUT premortem.
      const premortemPrompt = `Question: ${question}\n\nThis is the PREMORTEM phase. Your only job in this call is to list 3 specific, distinct ways your eventual answer to this question could be wrong. You will write the actual answer in a SEPARATE call after this one — not now.\n\nImagine you have already answered the question, and a year from now you discover the answer was meaningfully wrong. What are 3 specific, distinct ways it could have been wrong?\n\nOutput EXACTLY three lines, in this exact format, with NO preamble, NO answer, NO analysis, NO web search:\n\nPREMORTEM 1: <one sentence, concrete: "I might have assumed X when actually Y", not "I might be wrong">\nPREMORTEM 2: <one sentence, concrete and distinct from #1>\nPREMORTEM 3: <one sentence, concrete and distinct from #1 and #2>\n\nDo NOT write your answer to the original question here. Do NOT search the web. Do NOT add summary, conclusion, or any content beyond the three PREMORTEM lines. The actual answer is a separate call after this one.`;

      const premortemSystem = `You are in the PREMORTEM phase of a multi-model debate. Your ONLY output is 3 PREMORTEM lines in the exact format specified — nothing else.

Critical: do NOT draft the answer in this call. Do NOT search the web. Do NOT write any content beyond the three PREMORTEM lines. You will produce your actual answer in a separate call after this one. Over-producing here breaks the protocol — the premortem must precede position-taking, not co-occur with it.`;

      const premortemResponses: Record<string, string> = {};
      for (const member of debaters) {
        const existingPremortem = row(0, member);
        if (existingPremortem) {
          premortemResponses[member] = sanitizePremortem(existingPremortem.response);
        }
      }
      const needPremortem = debaters.filter((member) => !(member in premortemResponses));
      if (needPremortem.length > 0) {
        const premortemBatch = await batch.triggerByTaskAndWait(
          needPremortem.map((member) => ({
            task: TASK_MAP[member],
            payload: {
              prompt: premortemPrompt,
              systemInstruction: premortemSystem,
              search: false,
            },
          }))
        );

        for (let i = 0; i < needPremortem.length; i++) {
          const member = needPremortem[i];
          const result = premortemBatch.runs[i];
          if (!result.ok) {
            // Premortem failure is non-fatal — proceed without it for that member.
            premortemResponses[member] = "";
            continue;
          }
          // Store sanitized version (PREMORTEM lines only) for Round 1 prompt,
          // but persist the full raw response in the DB for inspection. Some
          // models over-complete the premortem call by drafting a full answer;
          // we keep their raw output as evidence but only feed the PREMORTEM
          // lines forward so position-taking happens in Round 1, not here.
          premortemResponses[member] = sanitizePremortem(result.output.response);
          await insertRound(
            sessionId,
            0,
            member,
            "premortem",
            premortemPrompt,
            result.output.response,
            result.output.modelId,
            result.output.durationMs,
            result.output.inputTokens,
            result.output.outputTokens,
            null
          );
        }
      }

      // ── Round 1: Debaters answer independently (with private premortem context) ──
      const buildRound1Prompt = (member: CouncilMember): string => {
        const premortemContext = premortemResponses[member]
          ? `Your private premortem (your own reflections on how you might be wrong — not shared with other models):\n${premortemResponses[member]}\n\n`
          : "";
        return `Question: ${question}\n\n${premortemContext}Before answering, search the web for any factual claims you intend to make. Do not answer from training data alone unless you have verified the question does not reference current or user-specific information.\n\nProvide your independent answer in this exact format:\n\nANSWER:\n<your answer — matter of fact, concise, no pontification>\n\nCONFIDENCE: <integer 0-10, your calibrated confidence in your answer>\n\nEVIDENCE THAT WOULD CHANGE MY ANSWER:\n<one specific piece of evidence that, if true, would shift your answer>`;
      };

      const round1Responses: Record<string, string> = {};
      for (const member of debaters) {
        const existingAnswer = row(1, member);
        if (existingAnswer) round1Responses[member] = existingAnswer.response;
      }
      const round1Failed: string[] = [];
      const needRound1 = debaters.filter((member) => !row(1, member));
      if (needRound1.length > 0) {
        const round1Prompts: Record<string, string> = {};
        const round1Batch = await batch.triggerByTaskAndWait(
          needRound1.map((member) => {
            const prompt = buildRound1Prompt(member);
            round1Prompts[member] = prompt;
            return {
              task: TASK_MAP[member],
              payload: {
                prompt,
                systemInstruction: DEBATE_SYSTEM,
              },
            };
          })
        );

        for (let i = 0; i < needRound1.length; i++) {
          const member = needRound1[i];
          const result = round1Batch.runs[i];
          if (!result.ok) {
            round1Failed.push(member);
            continue;
          }

          round1Responses[member] = result.output.response;
          await insertRound(
            sessionId,
            1,
            member,
            "answer",
            round1Prompts[member],
            result.output.response,
            result.output.modelId,
            result.output.durationMs,
            result.output.inputTokens,
            result.output.outputTokens,
            parseConfidence(result.output.response)
          );
          await postRound(1, member, result.output.response);
        }
      }

      const answering = debaters.filter((member) => round1Responses[member]);
      if (answering.length === 0) {
        throw new Error(
          `Round 1 failed for every debater: ${round1Failed.join(", ")}`
        );
      }

      if (threadId) {
        await updateSession(sessionId, { discordThreadId: threadId });
      }

      // ── Round 2: Anonymized critique with per-reviewer order randomization ──
      // Skip if only 1 debater (nothing to critique). For 2+, each reviewer sees
      // peers as Response A/B/C with a per-reviewer-randomized mapping. Identity
      // anonymization reduces sycophancy-driven belief shifts (96% IBC reduction
      // measured on prompt-level anonymization in arxiv 2510.07517).
      const round2Responses: Record<string, string> = {};
      const round2Mappings: Record<string, Record<string, string>> = {}; // reviewer -> { A: peerName, B: peerName, ... }
      const round2Failed: string[] = [];

      for (const member of answering) {
        const existingCritique = row(2, member);
        if (!existingCritique) continue;
        round2Responses[member] = existingCritique.response;
        round2Mappings[member] = recoverPeerMapping(
          existingCritique.prompt,
          round1Responses
        );
      }

      const needRound2 =
        answering.length >= 2
          ? answering.filter((member) => !row(2, member))
          : [];
      if (needRound2.length > 0) {
        const round2Prompts: Record<string, string> = {};
        const round2Batch = await batch.triggerByTaskAndWait(
          needRound2.map((member) => {
            const peers = answering.filter((m) => m !== member);
            const shuffledPeers = shuffleArray(peers);
            const labels = ["A", "B", "C", "D"].slice(0, shuffledPeers.length);

            const mapping: Record<string, string> = {};
            shuffledPeers.forEach((m, idx) => {
              mapping[labels[idx]] = m;
            });
            round2Mappings[member] = mapping;

            const otherResponses = shuffledPeers
              .map(
                (m, idx) =>
                  `Response ${labels[idx]}:\n${round1Responses[m]}`
              )
              .join("\n\n");

            const critiquePrompt = `Original question: ${question}\n\nYour Round 1 answer:\n${round1Responses[member]}\n\nOther participants' answers (anonymized — model identities are hidden to reduce identity bias):\n${otherResponses}\n\nFor each other participant's answer:\n1. Identify their single strongest claim and briefly say why it's strong.\n2. Identify their single weakest claim and explain why it's wrong or unsupported.\n3. If their answer changes your position on anything, state what you'd revise and why.\n\nReference responses by their letter (e.g., "Response A's strongest claim is..."). Be concise. No preamble.\n\nAfter your critique, state your updated confidence in your Round 1 answer:\n\nUPDATED CONFIDENCE: <integer 0-10, your confidence in your Round 1 answer after seeing the others>`;
            round2Prompts[member] = critiquePrompt;

            return {
              task: TASK_MAP[member],
              payload: {
                prompt: critiquePrompt,
                systemInstruction: DEBATE_SYSTEM,
              },
            };
          })
        );

        for (let i = 0; i < needRound2.length; i++) {
          const member = needRound2[i];
          const result = round2Batch.runs[i];

          if (!result.ok) {
            round2Failed.push(member);
            continue;
          }

          round2Responses[member] = result.output.response;
          await insertRound(
            sessionId,
            2,
            member,
            "critique",
            round2Prompts[member],
            result.output.response,
            result.output.modelId,
            result.output.durationMs,
            result.output.inputTokens,
            result.output.outputTokens,
            parseConfidence(result.output.response)
          );
          await postRound(2, member, result.output.response);
        }
      }

      // ── Round 3: Chairman synthesis ──
      // The chairman did not participate in Round 1 or Round 2. Round 2 critiques
      // reference peers as "Response A/B/C..." — we annotate each critique with
      // its per-reviewer mapping so the chairman can decode the references.
      const allRoundsData: Array<{
        round: number;
        member: string;
        role: string;
        response: string;
      }> = [];

      for (const member of answering) {
        allRoundsData.push({
          round: 1,
          member,
          role: "answer",
          response: round1Responses[member],
        });
      }
      for (const member of answering) {
        if (round2Responses[member]) {
          const mapping = round2Mappings[member];
          const mappingNote = mapping
            ? `(Note for synthesizer: ${member} saw peers as ${Object.entries(
                mapping
              )
                .map(([letter, name]) => `${letter}=${name}`)
                .join(", ")})`
            : "";
          const annotatedResponse = mappingNote
            ? `${mappingNote}\n${round2Responses[member]}`
            : round2Responses[member];
          allRoundsData.push({
            round: 2,
            member,
            role: "critique",
            response: annotatedResponse,
          });
        }
      }

      const gaps: string[] = [];
      if (round1Failed.length > 0) {
        gaps.push(`No Round 1 answer from: ${round1Failed.join(", ")}.`);
      }
      if (round2Failed.length > 0) {
        gaps.push(`No Round 2 critique from: ${round2Failed.join(", ")}.`);
      }

      const priorSynthesis = row(3, chairman);
      let synthesisText: string;
      if (priorSynthesis) {
        synthesisText = priorSynthesis.response;
      } else {
        const synthesisResult = await tasks.triggerAndWait("council-synthesize", {
          question,
          allRounds: allRoundsData,
          synthesizer: chairman,
          gaps,
        });

        if (!synthesisResult.ok) {
          throw new Error(
            `Synthesis failed: ${JSON.stringify(synthesisResult.error)}`
          );
        }

        const synthesisOutput = synthesisResult.output as {
          synthesis: string;
          modelId: string;
          durationMs: number;
          prompt: string;
          inputTokens?: number;
          outputTokens?: number;
        };
        synthesisText = synthesisOutput.synthesis;

        await insertRound(
          sessionId,
          3,
          chairman,
          "synthesize",
          synthesisOutput.prompt,
          synthesisOutput.synthesis,
          synthesisOutput.modelId,
          synthesisOutput.durationMs,
          synthesisOutput.inputTokens,
          synthesisOutput.outputTokens,
          parseConfidence(synthesisOutput.synthesis)
        );

        await postRound(3, chairman, synthesisOutput.synthesis);

        const r1Confidences: number[] = [];
        const r2Confidences: number[] = [];
        for (const member of answering) {
          const r1c = parseConfidence(round1Responses[member]);
          if (r1c !== null) r1Confidences.push(r1c);
          if (round2Responses[member]) {
            const r2c = parseConfidence(round2Responses[member]);
            if (r2c !== null) r2Confidences.push(r2c);
          }
        }
        const diagnostic = computeDispersionDiagnostic(
          r1Confidences,
          r2Confidences
        );
        await postRound(3, chairman, formatDiagnosticForDiscord(diagnostic));
      }

      // ── Complete ──
      const totalDurationMs = Date.now() - startTime;
      await updateSession(sessionId, {
        status: "completed",
        synthesizer: chairman,
        synthesis: synthesisText,
        totalDurationMs,
        error: "",
      });

      return { sessionId, status: "completed", totalDurationMs };
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      const maxAttempts = ctx.run.maxAttempts ?? 1;
      if (ctx.attempt.number >= maxAttempts) {
        try {
          await updateSession(sessionId, {
            status: "failed",
            error: errorMessage,
          });
        } catch (writeError) {
          console.error("Failed to record session failure:", writeError);
        }
      }
      throw error;
    }
  },
});
