// Pure debate-health helpers. The orchestrator, the session API, and the
// tests all use this file so the web page and Discord agree on the flag.

export interface DispersionDiagnostic {
  flag: "healthy" | "mixed" | "groupthink" | "insufficient";
  description: string;
  r1Mean: number;
  r2Mean: number;
  r1Stddev: number;
  r2Stddev: number;
  r1Count: number;
  r2Count: number;
}

export function parseConfidence(text: string): number | null {
  if (!text) return null;
  // The last confidence line wins, so "UPDATED CONFIDENCE" is kept when a
  // model also echoed the Round 1 "CONFIDENCE" line.
  const matches = [...text.matchAll(/(?:UPDATED\s+)?CONFIDENCE:\s*(\d{1,2})/gi)];
  if (matches.length === 0) return null;
  const n = parseInt(matches[matches.length - 1][1], 10);
  if (Number.isNaN(n) || n < 0 || n > 10) return null;
  return n;
}

export function sanitizePremortem(text: string): string {
  if (!text) return "";
  const kept: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(?:\*\*)?PREMORTEM\s+[123]\s*(?:\*\*)?\s*:/i.test(line)) {
      kept.push(line.trim());
    }
  }
  return kept.join("\n");
}

export function computeStats(values: number[]): { mean: number; stddev: number } {
  if (values.length === 0) return { mean: 0, stddev: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance =
    values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
  return { mean, stddev: Math.sqrt(variance) };
}

// Healthy debate surfaces doubt (mean drops, dispersion holds or widens).
// Groupthink is the opposite: mean rises and dispersion narrows.
export function computeDispersionDiagnostic(
  r1Values: number[],
  r2Values: number[]
): DispersionDiagnostic {
  const r1 = computeStats(r1Values);
  const r2 = computeStats(r2Values);
  const base = {
    r1Mean: r1.mean,
    r2Mean: r2.mean,
    r1Stddev: r1.stddev,
    r2Stddev: r2.stddev,
    r1Count: r1Values.length,
    r2Count: r2Values.length,
  };

  if (r1Values.length < 2 || r2Values.length < 2) {
    return {
      ...base,
      flag: "insufficient",
      description:
        "Insufficient confidence data for diagnostic (need at least 2 confidence readings per round).",
    };
  }

  const meanDelta = r2.mean - r1.mean;
  const stddevDelta = r2.stddev - r1.stddev;

  if (meanDelta < -0.1 && stddevDelta >= -0.2) {
    return {
      ...base,
      flag: "healthy",
      description:
        "Healthy debate — peer review surfaced doubt and members did not converge prematurely.",
    };
  }

  if (meanDelta > 0.1 && stddevDelta < -0.3) {
    return {
      ...base,
      flag: "groupthink",
      description:
        "Possible groupthink — confidence rose and dispersion narrowed. Members may have anchored to a confident voice rather than evaluated on merit. Treat the verdict with extra skepticism.",
    };
  }

  return {
    ...base,
    flag: "mixed",
    description:
      "Mixed signal — debate did not cleanly converge or fail. Treat the verdict with normal caution.",
  };
}

export function diagnosticFromRounds(
  rounds: Array<{ round_number: number; confidence: number | null }>
): DispersionDiagnostic {
  const r1 = rounds
    .filter((r) => r.round_number === 1 && r.confidence != null)
    .map((r) => r.confidence as number);
  const r2 = rounds
    .filter((r) => r.round_number === 2 && r.confidence != null)
    .map((r) => r.confidence as number);
  return computeDispersionDiagnostic(r1, r2);
}

export function formatDiagnosticForDiscord(d: DispersionDiagnostic): string {
  const mark =
    d.flag === "healthy"
      ? "🟢"
      : d.flag === "groupthink"
        ? "🔴"
        : d.flag === "mixed"
          ? "🟡"
          : "⚪";
  return `${mark} **Debate Health Diagnostic**\n\n${d.description}\n\nRound 1 (initial): mean **${d.r1Mean.toFixed(1)}**, spread **±${d.r1Stddev.toFixed(1)}** (n=${d.r1Count})\nRound 2 (post-critique): mean **${d.r2Mean.toFixed(1)}**, spread **±${d.r2Stddev.toFixed(1)}** (n=${d.r2Count})`;
}

// Round 2 prompts are stored. On a retry the letter mapping is not in memory,
// so recover it by finding each peer's Round 1 answer under "Response X:".
export function recoverPeerMapping(
  prompt: string,
  answersByMember: Record<string, string>
): Record<string, string> {
  const mapping: Record<string, string> = {};
  for (const [member, answer] of Object.entries(answersByMember)) {
    if (!answer) continue;
    const idx = prompt.indexOf(answer);
    if (idx === -1) continue;
    const before = prompt.slice(Math.max(0, idx - 40), idx);
    const match = before.match(/Response ([A-D]):\s*$/);
    if (match) mapping[match[1]] = member;
  }
  return mapping;
}
