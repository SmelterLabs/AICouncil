import express from "express";
import { join } from "path";
import {
  createSession,
  failInterruptedSessions,
  getSession,
  listSessions,
} from "./lib/db";
import { runDebate } from "./lib/debate";
import { CouncilMember, CouncilMode, MODES, SessionStatus } from "./lib/types";

const app = express();
const PORT = Number(process.env.PORT) || 3001;
// No sign-in on this API and every debate spends subscription allowance, so it
// listens on loopback only; Tailscale Serve is the one way in from other machines.
const HOST = "127.0.0.1";

// Middleware
app.use(express.json());

// CORS for web frontend
app.use((_req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "Content-Type");
  res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  next();
});

// Serve static web frontend
app.use(express.static(join(__dirname, "..", "web")));

// ── Health Check ──
app.get("/health", (_req, res) => {
  res.json({ status: "ok", uptime: process.uptime() });
});

// ── Start a Council Debate ──
app.post("/council", async (req, res) => {
  try {
    const { question, members, triggeredBy, mode = "standard", facts } = req.body;

    if (!question || typeof question !== "string" || !question.trim()) {
      res.status(400).json({ error: "question is required" });
      return;
    }

    const allMembers: CouncilMember[] = ["gemini", "claude", "grok", "gpt"];
    const councilMembers: CouncilMember[] = members || allMembers;
    if (
      !Array.isArray(councilMembers) ||
      councilMembers.length === 0 ||
      councilMembers.some((m) => !allMembers.includes(m))
    ) {
      res.status(400).json({ error: `members must be drawn from ${allMembers.join(", ")}` });
      return;
    }
    if (!MODES.includes(mode)) {
      res.status(400).json({ error: `mode must be one of ${MODES.join(", ")}` });
      return;
    }
    if (facts !== undefined && facts !== null && typeof facts !== "string") {
      res.status(400).json({ error: "facts must be text" });
      return;
    }
    const givenFacts = facts?.trim() || null;
    const source = triggeredBy || "api";

    const sessionId = await createSession(question.trim(), councilMembers, source, mode as CouncilMode, givenFacts);

    // Fire and forget — the debate runs in this process and records its own
    // failure on the session; this catch only keeps a rejection from going unhandled.
    runDebate(sessionId, question.trim(), councilMembers, mode as CouncilMode, givenFacts).catch((error) =>
      console.error(`Debate ${sessionId} failed:`, error)
    );

    res.status(201).json({ sessionId, status: "pending" });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("Failed to start council debate:", message);
    res.status(500).json({ error: message });
  }
});

// Express 4 does not catch a rejected async handler: Node exits and every
// debate in flight dies with it. A failed read answers 500 instead.
const read = (handler: express.RequestHandler): express.RequestHandler => (req, res, next) =>
  Promise.resolve(handler(req, res, next)).catch((error) => {
    console.error(`${req.method} ${req.path} failed:`, error);
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  });

// ── Get a Session ──
app.get("/council/:id", read(async (req, res) => {
  const session = await getSession(String(req.params.id));
  if (!session) {
    res.status(404).json({ error: "Session not found" });
    return;
  }
  res.json(session);
}));

// ── List Sessions ──
app.get("/council", read(async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit as string) || 20, 100);
  const offset = parseInt(req.query.offset as string) || 0;
  const status = req.query.status as SessionStatus | undefined;

  const result = await listSessions(limit, offset, status);
  res.json(result);
}));

// Debates live in this process, so one that was running when the service
// stopped can never finish. Mark those failed before taking new requests.
failInterruptedSessions().then((count) => {
  if (count) console.log(`Marked ${count} interrupted debate(s) as failed`);
  app.listen(PORT, HOST, () => {
    console.log(`AI Council API running on ${HOST}:${PORT}`);
  });
});
