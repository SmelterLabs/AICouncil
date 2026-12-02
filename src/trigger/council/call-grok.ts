import { task } from "@trigger.dev/sdk/v3";
import { createLLMClient } from "../../lib/llm-client";
import { traceLLM } from "../lib/langfuse";

export const callGrok = task({
  id: "council-call-grok",
  run: async (payload: {
    prompt: string;
    systemInstruction: string;
    search?: boolean;
  }) => {
    const start = Date.now();
    const client = createLLMClient("grok");
    const result = await traceLLM(
      "council-grok",
      () =>
        client.generate(payload.prompt, payload.systemInstruction, {
          search: payload.search,
        }),
      payload.prompt
    );
    const durationMs = Date.now() - start;

    return {
      response: result.response,
      modelId: result.modelId,
      durationMs,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
    };
  },
});
