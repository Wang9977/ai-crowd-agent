import { createClient, type RedisClientType } from "redis";
import { createAgentSession } from "../src/agent";
import type { AgentSessionState } from "../src/agent";

const sessions = new Map<string, AgentSessionState>();
const sessionTtlSeconds = Number(process.env.SESSION_TTL_SECONDS ?? 60 * 60 * 24);
let redisClient: RedisClientType | null = null;
let redisReady = false;

function sessionKey(sessionId: string) {
  return `agent:session:${sessionId}`;
}

function assertSessionOwner(session: AgentSessionState, userId: string, sceneId: string) {
  if (session.userId !== userId || session.sceneId !== sceneId) {
    throw new Error("session_forbidden");
  }
  return session;
}

function getRedisClient() {
  if (!process.env.REDIS_URL) return null;
  if (!redisClient) {
    redisClient = createClient({ url: process.env.REDIS_URL });
    redisClient.on("error", (error) => {
      redisReady = false;
      console.error("Redis session store error:", error);
    });
    redisClient.on("ready", () => {
      redisReady = true;
    });
  }
  return redisClient;
}

export async function initSessionStore() {
  const client = getRedisClient();
  if (!client) return false;
  if (!client.isOpen) await client.connect();
  redisReady = true;
  return true;
}

export async function getSession(sessionId?: string, userId = "operator_lucas", sceneId = "retail_marketing") {
  const client = getRedisClient();
  if (sessionId && client && redisReady) {
    const serialized = await client.get(sessionKey(sessionId));
    if (serialized) return assertSessionOwner(JSON.parse(serialized) as AgentSessionState, userId, sceneId);
  }

  if (sessionId && sessions.has(sessionId)) {
    return assertSessionOwner(sessions.get(sessionId)!, userId, sceneId);
  }

  const session = createAgentSession(userId, sceneId);
  await saveSession(session);
  return session;
}

export async function saveSession(session: AgentSessionState) {
  const client = getRedisClient();
  if (client && redisReady) {
    await client.set(sessionKey(session.sessionId), JSON.stringify(session), {
      EX: sessionTtlSeconds,
    });
    return;
  }
  sessions.set(session.sessionId, session);
}

export function sessionStoreStatus() {
  return {
    provider: redisReady ? "redis" : "memory",
    ttlSeconds: sessionTtlSeconds,
    redisConfigured: Boolean(process.env.REDIS_URL),
  };
}
