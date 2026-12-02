import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeDispersionDiagnostic,
  parseConfidence,
  recoverPeerMapping,
  sanitizePremortem,
} from "./debate-health";

describe("parseConfidence", () => {
  it("reads a single confidence line", () => {
    assert.equal(parseConfidence("ANSWER:\nok\n\nCONFIDENCE: 7\n"), 7);
  });

  it("keeps the later updated confidence", () => {
    const text = "CONFIDENCE: 8\n\nUPDATED CONFIDENCE: 4";
    assert.equal(parseConfidence(text), 4);
  });

  it("rejects values outside 0-10 and missing lines", () => {
    assert.equal(parseConfidence("CONFIDENCE: 11"), null);
    assert.equal(parseConfidence("CONFIDENCE: -1"), null);
    assert.equal(parseConfidence("no number here"), null);
    assert.equal(parseConfidence(""), null);
  });
});

describe("sanitizePremortem", () => {
  it("keeps only the three premortem lines", () => {
    const raw = [
      "Sure, here is my answer too.",
      "PREMORTEM 1: I might have assumed the price was current.",
      "**PREMORTEM 2:** I might have trusted an unnamed source.",
      "ANSWER: this should not survive",
      "PREMORTEM 3: I might have ignored the date.",
    ].join("\n");
    assert.equal(
      sanitizePremortem(raw),
      [
        "PREMORTEM 1: I might have assumed the price was current.",
        "**PREMORTEM 2:** I might have trusted an unnamed source.",
        "PREMORTEM 3: I might have ignored the date.",
      ].join("\n")
    );
  });

  it("returns empty when the model did not follow the format", () => {
    assert.equal(sanitizePremortem("I think the answer is 4."), "");
  });
});

describe("computeDispersionDiagnostic", () => {
  it("flags healthy when the mean drops and the spread holds", () => {
    const d = computeDispersionDiagnostic([8, 8, 7], [5, 6, 4]);
    assert.equal(d.flag, "healthy");
  });

  it("flags groupthink when confidence rises and the spread narrows", () => {
    const d = computeDispersionDiagnostic([4, 8, 6], [8, 8, 8]);
    assert.equal(d.flag, "groupthink");
  });

  it("flags insufficient below two readings per round", () => {
    const d = computeDispersionDiagnostic([8], [4]);
    assert.equal(d.flag, "insufficient");
  });
});

describe("recoverPeerMapping", () => {
  it("reads letter labels back off a stored round 2 prompt", () => {
    const answers = {
      claude: "Claude says the market is crowded.",
      gpt: "GPT says distribution is the hard part.",
    };
    const prompt = [
      "Other participants' answers:",
      "Response B:",
      answers.gpt,
      "",
      "Response A:",
      answers.claude,
    ].join("\n");
    assert.deepEqual(recoverPeerMapping(prompt, answers), {
      A: "claude",
      B: "gpt",
    });
  });
});
