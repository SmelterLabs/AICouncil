import { defineConfig } from "@trigger.dev/sdk/v3";
import { AnthropicInstrumentation } from "@arizeai/openinference-instrumentation-anthropic";
import { OpenAIInstrumentation } from "@arizeai/openinference-instrumentation-openai";

export default defineConfig({
  project: "proj_apzdtbbbzumcfgyqcztp",
  runtime: "node",
  logLevel: "log",
  dirs: ["./src/trigger"],
  // A full debate is premortem + two rounds + synthesis, and the current
  // models spend time searching and thinking. 300s was ending the run
  // before synthesis. Trigger retries then start over; the orchestrator
  // resumes from rows already stored.
  maxDuration: 900,
  telemetry: {
    instrumentations: [
      new AnthropicInstrumentation(),
      new OpenAIInstrumentation(),
    ],
  },
});
