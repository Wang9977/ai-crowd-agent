import "dotenv/config";
import type { IncomingMessage, ServerResponse } from "node:http";
import { getSession, initSessionStore, saveSession, sessionStoreStatus } from "./sessionStore";
import { runAgentTurn, type AgentRuntimeEvent } from "./agentRuntime";
import { resolveBrandCategory } from "./brandCategoryService";
import { getHistory, getHistorySession, initMemoryStore, saveSessionHistory, writeCrowdRuleMemory } from "./memoryStore";
import { runtimePolicy, validatePrincipal } from "./runtimePolicy";
import { runDailyRagSync } from "./ragSyncService";

const memoryEnabled = Boolean(process.env.DATABASE_URL);
let storeInitPromise: Promise<void> | null = null;

export function ensureStoresInitialized() {
  storeInitPromise ??= Promise.all([
    initMemoryStore()
      .then((enabled) => {
        console.log(enabled ? "Postgres long-term memory enabled" : "Postgres long-term memory disabled; set DATABASE_URL to enable it");
      })
      .catch((error) => {
        console.error("Postgres long-term memory init failed:", error);
      }),
    initSessionStore()
      .then((enabled) => {
        console.log(enabled ? "Redis short-term session store enabled" : "Redis short-term session store disabled; using in-memory sessions");
      })
      .catch((error) => {
        console.error("Redis short-term session store init failed; using in-memory sessions:", error);
      }),
  ]).then(() => undefined);
  return storeInitPromise;
}

function setCors(req: IncomingMessage, res: ServerResponse) {
  const allowedOrigins = (process.env.AGENT_CORS_ORIGIN ?? "http://127.0.0.1:3001,http://localhost:3001,http://127.0.0.1:3000,http://localhost:3000")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  const requestOrigin = req.headers.origin;
  const allowOrigin = requestOrigin && allowedOrigins.includes(requestOrigin) ? requestOrigin : allowedOrigins[0];

  res.setHeader("Access-Control-Allow-Origin", allowOrigin);
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Max-Age", "86400");
  res.setHeader("Vary", "Origin");
}

function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    let body = "";
    let settled = false;
    req.on("data", (chunk) => {
      if (settled) return;
      body += chunk;
      if (body.length > runtimePolicy.maxInputChars * 2) {
        settled = true;
        reject(new Error("request_too_large"));
      }
    });
    req.on("end", () => {
      if (settled) return;
      try {
        settled = true;
        resolve(JSON.parse(body || "{}") as T);
      } catch (error) {
        settled = true;
        reject(error);
      }
    });
    req.on("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

function writeSSE(res: ServerResponse, payload: AgentRuntimeEvent) {
  res.write(`event: ${payload.event}\n`);
  res.write(`data: ${JSON.stringify(payload.data)}\n\n`);
}

function getRequestPath(req: IncomingMessage) {
  return new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`).pathname;
}

export async function handleAgentRequest(req: IncomingMessage, res: ServerResponse) {
  setCors(req, res);

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  await ensureStoresInitialized();
  const path = getRequestPath(req);

  if (req.method === "GET" && (path === "/health" || path === "/api/health")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        ok: true,
        memory: { enabled: memoryEnabled, provider: memoryEnabled ? "postgres" : "disabled" },
        session: sessionStoreStatus(),
      }),
    );
    return;
  }

  if ((req.method === "POST" || req.method === "GET") && path === "/api/rag/sync") {
    const expected = process.env.CRON_SECRET;
    if ((!expected && process.env.NODE_ENV === "production") || (expected && req.headers.authorization !== `Bearer ${expected}`)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, reason: "unauthorized" }));
      return;
    }
    try {
      const result = await runDailyRagSync();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, ...result }));
    } catch (error) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, reason: error instanceof Error ? error.message : "unknown_error" }));
    }
    return;
  }

  if (req.method === "GET" && path === "/api/brand-category/resolve") {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
    const query = url.searchParams.get("query") ?? "";
    const userId = url.searchParams.get("userId") ?? "operator_lucas";
    const sceneId = url.searchParams.get("sceneId") ?? "retail_marketing";
    validatePrincipal(userId, sceneId);
    const result = await resolveBrandCategory(query, userId, sceneId);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: result }));
    return;
  }

  if (req.method === "GET" && path === "/api/agent/history") {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
    const userId = url.searchParams.get("userId") ?? "operator_lucas";
    const sceneId = url.searchParams.get("sceneId") ?? "retail_marketing";
    validatePrincipal(userId, sceneId);
    const requestedLimit = Number(url.searchParams.get("limit") ?? 20);
    const limit = Number.isFinite(requestedLimit) ? Math.min(100, Math.max(1, Math.trunc(requestedLimit))) : 20;
    const sessionId = url.searchParams.get("sessionId");
    const data = sessionId ? await getHistorySession(sessionId, userId, sceneId) : await getHistory(userId, sceneId, limit);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, data }));
    return;
  }

  if (req.method === "POST" && path === "/api/agent/memory/confirm") {
    try {
      const body = await readJsonBody<{ sessionId?: string; userId?: string; sceneId?: string }>(req);
      validatePrincipal(body.userId ?? "operator_lucas", body.sceneId ?? "retail_marketing");
      const session = await getSession(body.sessionId, body.userId, body.sceneId);
      if (!session.latestResult || !session.latestResult.canCreate) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, reason: "no_creatable_result" }));
        return;
      }
      const saved = await writeCrowdRuleMemory(
        session.userId,
        session.sceneId,
        session.workingInput,
        session.latestResult,
        session.activeTraceId ?? "",
      );
      res.writeHead(saved.saved ? 200 : 400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: saved.saved, ...saved }));
    } catch (error) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, reason: error instanceof Error ? error.message : "unknown_error" }));
    }
    return;
  }

  if (req.method === "POST" && path === "/api/agent/chat/stream") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    try {
      const body = await readJsonBody<{ sessionId?: string; message: string; userId?: string; sceneId?: string }>(req);
      const userId = body.userId ?? "operator_lucas";
      const sceneId = body.sceneId ?? "retail_marketing";
      validatePrincipal(userId, sceneId);
      if (typeof body.message !== "string" || body.message.length > runtimePolicy.maxInputChars) throw new Error("invalid_message");
      const session = await getSession(body.sessionId, userId, sceneId);
      const nextSession = await runAgentTurn(session, body.message, (event) => writeSSE(res, event));
      await saveSession(nextSession);
      await saveSessionHistory(nextSession).catch((error) => {
        console.error("Save session history failed:", error);
      });
    } catch (error) {
      writeSSE(res, {
        event: "error",
        data: { message: error instanceof Error ? error.message : "unknown error" },
      });
    } finally {
      res.end();
    }
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "not_found" }));
}
