import pg from "pg";
import type { AgentSessionState, MainAgentResult } from "../src/agent";

const { Pool } = pg;

let pool: pg.Pool | null = null;
let initialized = false;

function getPool() {
  if (!process.env.DATABASE_URL) return null;
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: false } : undefined,
    });
  }
  return pool;
}

export async function initMemoryStore() {
  const db = getPool();
  if (!db || initialized) return Boolean(db);

  await db.query(`
    CREATE TABLE IF NOT EXISTS agent_memories (
      id BIGSERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      scene_id TEXT NOT NULL,
      type TEXT NOT NULL,
      content TEXT NOT NULL,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await db.query("CREATE INDEX IF NOT EXISTS idx_agent_memories_scope ON agent_memories (user_id, scene_id, updated_at DESC);");
  await db.query("CREATE INDEX IF NOT EXISTS idx_agent_memories_payload ON agent_memories USING GIN (payload);");
  await db.query(`
    CREATE TABLE IF NOT EXISTS agent_session_history (
      session_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      scene_id TEXT NOT NULL,
      title TEXT NOT NULL,
      latest_message TEXT NOT NULL DEFAULT '',
      working_input TEXT NOT NULL DEFAULT '',
      pending_slots JSONB NOT NULL DEFAULT '[]'::jsonb,
      active_trace_id TEXT,
      messages JSONB NOT NULL DEFAULT '[]'::jsonb,
      latest_result JSONB,
      traces JSONB NOT NULL DEFAULT '[]'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await db.query("ALTER TABLE agent_session_history ADD COLUMN IF NOT EXISTS pending_slots JSONB NOT NULL DEFAULT '[]'::jsonb;");
  await db.query("ALTER TABLE agent_session_history ADD COLUMN IF NOT EXISTS active_trace_id TEXT;");
  await db.query("CREATE INDEX IF NOT EXISTS idx_agent_session_history_scope ON agent_session_history (user_id, scene_id, updated_at DESC);");
  await db.query("CREATE INDEX IF NOT EXISTS idx_agent_session_history_result ON agent_session_history USING GIN (latest_result);");
  initialized = true;
  return true;
}

export async function recallMemories(userId: string, sceneId: string, input: string, limit = 5) {
  const db = getPool();
  if (!db) return [];
  await initMemoryStore();

  const keywords = input
    .split(/[，,。；;\s]+/)
    .map((item) => item.trim())
    .filter((item) => item.length >= 2)
    .slice(0, 8);

  const result = await db.query<{ content: string; type: string; payload: unknown }>(
    `
      SELECT type, content, payload
      FROM agent_memories
      WHERE user_id = $1
        AND scene_id = $2
        AND (
          cardinality($3::text[]) = 0
          OR content ILIKE ANY (
            SELECT '%' || keyword || '%'
            FROM unnest($3::text[]) AS keyword
          )
        )
      ORDER BY updated_at DESC
      LIMIT $4
    `,
    [userId, sceneId, keywords, limit],
  );

  return result.rows;
}

export function formatMemoryContext(memories: Awaited<ReturnType<typeof recallMemories>>) {
  if (memories.length === 0) return "";
  return memories.map((memory, index) => `历史记忆${index + 1}：${memory.content}`).join("\n");
}

export async function writeCrowdRuleMemory(userId: string, sceneId: string, input: string, result: MainAgentResult, traceId: string) {
  const db = getPool();
  if (!db) return { saved: false, reason: "postgres_disabled" };
  if (!result.canCreate) return { saved: false, reason: "result_not_creatable" };
  if (result.condition.length === 0) return { saved: false, reason: "empty_condition" };
  await initMemoryStore();

  const insert = await db.query<{ id: string }>(
    `
      INSERT INTO agent_memories (user_id, scene_id, type, content, payload)
      VALUES ($1, $2, $3, $4, $5::jsonb)
      RETURNING id
    `,
    [
      userId,
      sceneId,
      "crowd_rule",
      input,
      JSON.stringify({
        traceId,
        intent: result.intent,
        condition: result.condition,
        dsl: result.dsl,
      }),
    ],
  );
  return { saved: true, id: insert.rows[0]?.id };
}

function makeSessionTitle(session: AgentSessionState) {
  const firstUserMessage = session.messages.find((message) => message.role === "user")?.content;
  const source = firstUserMessage || session.workingInput || session.latestResult?.intentLabel || "新会话";
  return source.length > 36 ? `${source.slice(0, 36)}...` : source;
}

function latestMessageContent(session: AgentSessionState) {
  return session.messages.at(-1)?.content ?? "";
}

export async function saveSessionHistory(session: AgentSessionState) {
  const db = getPool();
  if (!db) return { saved: false, reason: "postgres_disabled" };
  await initMemoryStore();

  await db.query(
    `
      INSERT INTO agent_session_history (
        session_id,
        user_id,
        scene_id,
        title,
        latest_message,
        working_input,
        pending_slots,
        active_trace_id,
        messages,
        latest_result,
        traces,
        updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10::jsonb, $11::jsonb, NOW())
      ON CONFLICT (session_id)
      DO UPDATE SET
        user_id = EXCLUDED.user_id,
        scene_id = EXCLUDED.scene_id,
        title = EXCLUDED.title,
        latest_message = EXCLUDED.latest_message,
        working_input = EXCLUDED.working_input,
        pending_slots = EXCLUDED.pending_slots,
        active_trace_id = EXCLUDED.active_trace_id,
        messages = EXCLUDED.messages,
        latest_result = EXCLUDED.latest_result,
        traces = EXCLUDED.traces,
        updated_at = NOW()
    `,
    [
      session.sessionId,
      session.userId,
      session.sceneId,
      makeSessionTitle(session),
      latestMessageContent(session),
      session.workingInput,
      JSON.stringify(session.pendingSlots),
      session.activeTraceId ?? null,
      JSON.stringify(session.messages),
      JSON.stringify(session.latestResult),
      JSON.stringify(session.traces),
    ],
  );
  return { saved: true };
}

export async function getHistory(userId: string, sceneId: string, limit = 20) {
  const db = getPool();
  if (!db) return [];
  await initMemoryStore();

  const result = await db.query<{
    session_id: string;
    title: string;
    latest_message: string;
    working_input: string;
    latest_result: unknown;
    created_at: string;
    updated_at: string;
  }>(
    `
      SELECT
        session_id,
        title,
        latest_message,
        working_input,
        latest_result,
        created_at,
        updated_at
      FROM agent_session_history
      WHERE user_id = $1
        AND scene_id = $2
      ORDER BY updated_at DESC
      LIMIT $3
    `,
    [userId, sceneId, limit],
  );

  return result.rows.map((row) => ({
    sessionId: row.session_id,
    title: row.title,
    latestMessage: row.latest_message,
    workingInput: row.working_input,
    latestResult: row.latest_result,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

export async function getHistorySession(sessionId: string, userId: string, sceneId: string): Promise<AgentSessionState | null> {
  const db = getPool();
  if (!db) return null;
  await initMemoryStore();

  const result = await db.query<{
    user_id: string;
    scene_id: string;
    messages: AgentSessionState["messages"];
    latest_result: AgentSessionState["latestResult"];
    traces: AgentSessionState["traces"];
    working_input: string;
    pending_slots: string[];
    active_trace_id: string | null;
  }>(
    `
      SELECT user_id, scene_id, messages, latest_result, traces, working_input, pending_slots, active_trace_id
      FROM agent_session_history
      WHERE session_id = $1
        AND user_id = $2
        AND scene_id = $3
      LIMIT 1
    `,
    [sessionId, userId, sceneId],
  );

  const row = result.rows[0];
  if (!row) return null;
  return {
    sessionId,
    userId: row.user_id,
    sceneId: row.scene_id,
    workingInput: row.working_input,
    pendingSlots: row.pending_slots,
    messages: row.messages,
    latestResult: row.latest_result,
    activeTraceId: row.active_trace_id ?? undefined,
    traces: row.traces,
  };
}
