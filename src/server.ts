import express, { NextFunction, Request, Response } from "express";
import { join } from "path";
import { tasks } from "@trigger.dev/sdk/v3";
import {
  createSession,
  getSession,
  listSessions,
} from "./lib/db";
import { diagnosticFromRounds } from "./lib/debate-health";
import { CouncilMember, SessionStatus } from "./lib/types";

const ALL_MEMBERS: CouncilMember[] = ["gemini", "claude", "grok", "gpt"];

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function parseMembers(members: unknown): CouncilMember[] {
  if (members === undefined || members === null) return ALL_MEMBERS;
  if (!Array.isArray(members) || members.length === 0) {
    throw new HttpError(400, "members must list at least one council member");
  }
  const invalid = members.filter(
    (member) => !ALL_MEMBERS.includes(member as CouncilMember)
  );
  if (invalid.length > 0) {
    throw new HttpError(400, `Unknown council members: ${invalid.join(", ")}`);
  }
  return [...new Set(members)] as CouncilMember[];
}

const app = express();
const PORT = process.env.PORT || 3001;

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

function asyncRoute(
  handler: (req: Request, res: Response) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    handler(req, res).catch(next);
  };
}

// ── Start a Council Debate ──
app.post(
  "/council",
  asyncRoute(async (req, res) => {
    const { question, members, triggeredBy } = req.body ?? {};

    if (!question || typeof question !== "string" || !question.trim()) {
      throw new HttpError(400, "question is required");
    }

    const councilMembers = parseMembers(members);
    const source = typeof triggeredBy === "string" && triggeredBy.trim()
      ? triggeredBy.trim()
      : "api";

    const sessionId = await createSession(question.trim(), councilMembers, source);

    await tasks.trigger("council-orchestrate", {
      sessionId,
      question: question.trim(),
      members: councilMembers,
    });

    res.status(201).json({ sessionId, status: "pending" });
  })
);

// ── List Sessions ──
// Registered before /council/:id so a bare list is never parsed as an id.
app.get(
  "/council",
  asyncRoute(async (req, res) => {
    const limit = Math.min(parseInt(req.query.limit as string) || 20, 100);
    const offset = parseInt(req.query.offset as string) || 0;
    const status = req.query.status as SessionStatus | undefined;

    const result = await listSessions(limit, offset, status);
    res.json(result);
  })
);

// ── Get a Session ──
app.get(
  "/council/:id",
  asyncRoute(async (req, res) => {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const session = await getSession(id);
    if (!session) {
      throw new HttpError(404, "Session not found");
    }
    res.json({
      ...session,
      diagnostic: diagnosticFromRounds(session.rounds),
    });
  })
);

app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const status = err instanceof HttpError ? err.status : 500;
  const message = err instanceof Error ? err.message : String(err);
  if (status >= 500) console.error("Request failed:", message);
  res.status(status).json({ error: message });
});

// Start server
app.listen(PORT, () => {
  console.log(`AI Council API running on port ${PORT}`);
});
