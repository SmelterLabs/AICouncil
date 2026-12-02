import { GoogleGenAI } from "@google/genai";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { CouncilMember } from "./types";

export interface LLMResponse {
  response: string;
  modelId: string;
  inputTokens?: number;
  outputTokens?: number;
}

export interface GenerateOptions {
  // Premortem calls pass false. The prompt already forbids search, and
  // leaving the tool attached makes models search and draft an answer anyway.
  search?: boolean;
}

export interface LLMClient {
  generate(
    prompt: string,
    systemInstruction: string,
    options?: GenerateOptions
  ): Promise<LLMResponse>;
}

// Verified against provider docs 2026-12-01.
// Gemini 4 Neon is the requested flagship (GA 2026-11-18). Claude Fable 5.2
// and Grok 4.7 were already the current flagships. GPT-6.2 Astra replaced
// GPT-6 Astra on 2026-11-17.
const GEMINI_MODEL = "gemini-4-neon";
const CLAUDE_MODEL = "claude-fable-5-2";
const GROK_MODEL = "grok-4.7";
const GPT_MODEL = "gpt-6.2-astra";

function createGeminiClient(): LLMClient {
  const ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY!,
    httpOptions: {
      timeout: 180_000, // search + thinking on Neon can exceed 2 min
      retryOptions: { attempts: 2 }, // 1 try + 1 retry (default is 5)
    },
  });

  return {
    async generate(prompt, systemInstruction, options) {
      const search = options?.search !== false;
      const result = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: prompt,
        config: {
          systemInstruction,
          ...(search ? { tools: [{ googleSearch: {} }] } : {}),
        },
      });
      const response = result.text ?? "";
      const usage = result.usageMetadata;
      // Neon bills thinking tokens at the output rate. The SDK reports them
      // separately from candidate tokens, so both have to be stored or the
      // session page underprices every Gemini call.
      const candidates = usage?.candidatesTokenCount;
      const thoughts = usage?.thoughtsTokenCount;
      const outputTokens =
        candidates == null && thoughts == null
          ? undefined
          : (candidates ?? 0) + (thoughts ?? 0);
      return {
        response,
        modelId: GEMINI_MODEL,
        inputTokens: usage?.promptTokenCount,
        outputTokens,
      };
    },
  };
}

function createClaudeClient(): LLMClient {
  const anthropic = new Anthropic();

  return {
    async generate(prompt, systemInstruction, options) {
      const search = options?.search !== false;
      const message = await anthropic.messages.create({
        model: CLAUDE_MODEL,
        max_tokens: 16000,
        system: systemInstruction,
        messages: [{ role: "user", content: prompt }],
        ...(search
          ? { tools: [{ type: "web_search_20260209" as const, name: "web_search" }] }
          : {}),
      });

      const response = message.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("\n");

      return {
        response,
        modelId: CLAUDE_MODEL,
        inputTokens: message.usage?.input_tokens,
        outputTokens: message.usage?.output_tokens,
      };
    },
  };
}

function createGrokClient(): LLMClient {
  const client = new OpenAI({
    apiKey: process.env.XAI_API_KEY,
    baseURL: "https://api.x.ai/v1",
  });

  return {
    async generate(prompt, systemInstruction, options) {
      const search = options?.search !== false;
      const response = await client.responses.create({
        model: GROK_MODEL,
        instructions: systemInstruction,
        input: prompt,
        ...(search ? { tools: [{ type: "web_search" as any }] } : {}),
      });
      return {
        response: response.output_text,
        modelId: GROK_MODEL,
        inputTokens: response.usage?.input_tokens,
        outputTokens: response.usage?.output_tokens,
      };
    },
  };
}

function createGptClient(): LLMClient {
  const client = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
  });

  return {
    async generate(prompt, systemInstruction, options) {
      const search = options?.search !== false;
      const response = await client.responses.create({
        model: GPT_MODEL,
        instructions: systemInstruction,
        input: prompt,
        // Current Responses tool. web_search_preview still works but lacks the
        // newer search controls (filters, external_web_access).
        ...(search ? { tools: [{ type: "web_search" as const }] } : {}),
      });
      return {
        response: response.output_text,
        modelId: GPT_MODEL,
        inputTokens: response.usage?.input_tokens,
        outputTokens: response.usage?.output_tokens,
      };
    },
  };
}

export function createLLMClient(member: CouncilMember): LLMClient {
  switch (member) {
    case "gemini":
      return createGeminiClient();
    case "claude":
      return createClaudeClient();
    case "grok":
      return createGrokClient();
    case "gpt":
      return createGptClient();
    default:
      throw new Error(`Unknown council member: ${member}`);
  }
}
