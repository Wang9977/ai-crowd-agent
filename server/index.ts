import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { getSession, saveSession } from "./sessionStore";
import { runAgentTurn, type AgentRuntimeEvent } from "./agentRuntime";

const port = Number(process.env.AGENT_SERVER_PORT ?? 8787);

function setCors(res: ServerResponse) {
  const allowedOrigins = (process.env.AGENT_CORS_ORIGIN ?? "http://127.0.0.1:3001,http://localhost:3001,http://127.0.0.1:3000,http://localhost:3000")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  const requestOrigin = res.req.headers.origin;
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
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(body || "{}") as T);
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function writeSSE(res: ServerResponse, payload: AgentRuntimeEvent) {
  res.write(`event: ${payload.event}\n`);
  res.write(`data: ${JSON.stringify(payload.data)}\n\n`);
}

const server = createServer(async (req, res) => {
  setCors(res);

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (req.method === "POST" && req.url === "/api/agent/chat/stream") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    try {
      const body = await readJsonBody<{ sessionId?: string; message: string; userId?: string; sceneId?: string }>(req);
      const session = getSession(body.sessionId, body.userId, body.sceneId);
      const nextSession = await runAgentTurn(session, body.message, (event) => writeSSE(res, event));
      saveSession(nextSession);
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
});

server.listen(port, "127.0.0.1", () => {
  console.log(`AI Crowd Agent SSE server listening on http://127.0.0.1:${port}`);
});
