import pg from "pg";
import type { TagDefinition } from "../src/agent/types";
import { ragSearchRelevantTags } from "../src/agent/services/tagService";
import { fetchWithPolicy, recordDegradation } from "./runtimePolicy";

const { Pool } = pg;
const embeddingDimension = Math.max(1, Math.min(2000, Number(process.env.RAG_EMBEDDING_DIMENSION ?? 1024)));
const embeddingModel = process.env.RAG_EMBEDDING_MODEL ?? "text-embedding-v4";
const embeddingBatchSize = Math.max(1, Math.min(100, Number(process.env.RAG_EMBEDDING_BATCH_SIZE ?? 10)));
let pool: pg.Pool | null = null;
let initialized = false;
let disabled = false;
type EmbeddingResponse = { data?: Array<{ index: number; embedding: number[] }> };

function getPool() {
  if (!process.env.DATABASE_URL || disabled) return null;
  pool ??= new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: false } : undefined });
  return pool;
}

function tagDocument(tag: TagDefinition) {
  return `标签名称：${tag.label}\n标签描述：${tag.description}`;
}

function vectorLiteral(values: number[]) {
  if (values.length !== embeddingDimension || values.some((value) => !Number.isFinite(value))) throw new Error("invalid_embedding_dimension");
  return `[${values.join(",")}]`;
}

export function currentSnapshotDate(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: process.env.RAG_SYNC_TIMEZONE ?? "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

async function embed(texts: string[]) {
  const apiKey = process.env.DASHSCOPE_API_KEY;
  const baseUrl = process.env.DASHSCOPE_BASE_URL;
  if (!apiKey || !baseUrl) throw new Error("embedding_not_configured");
  const response = await fetchWithPolicy("embedding", `${baseUrl.replace(/\/$/, "")}/embeddings`, {
    method: "POST", headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: embeddingModel, input: texts, dimensions: embeddingDimension }),
  }, { retryUnsafe: true });
  if (!response.ok) throw new Error(`embedding_api_failed_${response.status}`);
  const payload = await response.json() as EmbeddingResponse;
  const vectors = [...(payload.data ?? [])].sort((a, b) => a.index - b.index).map((item) => item.embedding);
  if (vectors.length !== texts.length) throw new Error("embedding_count_mismatch");
  return vectors;
}

async function initVectorStore() {
  const db = getPool();
  if (!db || initialized) return Boolean(db);
  try {
    await db.query("CREATE SCHEMA IF NOT EXISTS extensions");
    await db.query("CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions");
    await db.query(`CREATE TABLE IF NOT EXISTS agent_tag_embedding_snapshots (
      snapshot_date DATE PRIMARY KEY, status TEXT NOT NULL CHECK (status IN ('building','active','failed')),
      tag_count INTEGER NOT NULL DEFAULT 0, embedding_model TEXT NOT NULL, started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), completed_at TIMESTAMPTZ, error TEXT
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS agent_tag_embeddings_daily (
      snapshot_date DATE NOT NULL REFERENCES agent_tag_embedding_snapshots(snapshot_date) ON DELETE CASCADE,
      tag_code TEXT NOT NULL, tag_id TEXT NOT NULL, content TEXT NOT NULL, embedding_model TEXT NOT NULL,
      embedding extensions.vector(${embeddingDimension}) NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (snapshot_date, tag_code)
    )`);
    await db.query("CREATE INDEX IF NOT EXISTS idx_agent_tag_embeddings_daily_hnsw ON agent_tag_embeddings_daily USING hnsw (embedding extensions.vector_cosine_ops)");
    initialized = true;
    return true;
  } catch (error) {
    disabled = true;
    recordDegradation("embedding", `pgvector_init_failed:${error instanceof Error ? error.message : "unknown"}`);
    return false;
  }
}

/** Rebuilds a complete isolated snapshot and exposes it only after count validation. */
export async function rebuildDailyTagVectorSnapshot(tags: TagDefinition[], now = new Date(), options: { force?: boolean } = {}) {
  const db = getPool();
  if (!db || !(await initVectorStore())) throw new Error("vector_store_unavailable");
  const uniqueTags = [...new Map(tags.map((tag) => [tag.tagCode, tag])).values()];
  if (uniqueTags.length === 0) throw new Error("empty_tag_catalog");
  const date = currentSnapshotDate(now);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('agent_daily_tag_rag_sync'))");
    const existing = await client.query<{ tag_count: number }>("SELECT tag_count FROM agent_tag_embedding_snapshots WHERE snapshot_date=$1 AND status='active'", [date]);
    if (existing.rows[0] && !options.force) {
      await client.query("COMMIT");
      return { snapshotDate: date, tagCount: existing.rows[0].tag_count };
    }
    await client.query(`INSERT INTO agent_tag_embedding_snapshots (snapshot_date,status,tag_count,embedding_model,started_at,completed_at,error)
      VALUES ($1,'building',0,$2,NOW(),NULL,NULL) ON CONFLICT (snapshot_date) DO UPDATE SET status='building',tag_count=0,embedding_model=EXCLUDED.embedding_model,started_at=NOW(),completed_at=NULL,error=NULL`, [date, embeddingModel]);
    await client.query("DELETE FROM agent_tag_embeddings_daily WHERE snapshot_date=$1", [date]);
    for (let offset = 0; offset < uniqueTags.length; offset += embeddingBatchSize) {
      const batch = uniqueTags.slice(offset, offset + embeddingBatchSize);
      const vectors = await embed(batch.map(tagDocument));
      for (let index = 0; index < batch.length; index += 1) {
        const tag = batch[index];
        await client.query(`INSERT INTO agent_tag_embeddings_daily (snapshot_date,tag_code,tag_id,content,embedding_model,embedding)
          VALUES ($1,$2,$3,$4,$5,$6::extensions.vector)`, [date, tag.tagCode, tag.tagId, tagDocument(tag), embeddingModel, vectorLiteral(vectors[index])]);
      }
    }
    const count = await client.query<{ count: string }>("SELECT COUNT(*)::text count FROM agent_tag_embeddings_daily WHERE snapshot_date=$1", [date]);
    if (Number(count.rows[0]?.count) !== uniqueTags.length) throw new Error("daily_snapshot_incomplete");
    await client.query("UPDATE agent_tag_embedding_snapshots SET status='active',tag_count=$2,completed_at=NOW() WHERE snapshot_date=$1", [date, uniqueTags.length]);
    await client.query("DELETE FROM agent_tag_embedding_snapshots WHERE snapshot_date<$1", [date]);
    await client.query("COMMIT");
    console.info(JSON.stringify({ type: "rag_daily_sync", status: "success", snapshotDate: date, tagCount: uniqueTags.length, embeddingModel, timestamp: new Date().toISOString() }));
    return { snapshotDate: date, tagCount: uniqueTags.length };
  } catch (error) {
    await client.query("ROLLBACK");
    recordDegradation("embedding", `daily_sync_failed:${error instanceof Error ? error.message : "unknown"}`);
    throw error;
  } finally { client.release(); }
}

export async function retrieveAuthorizedTags(prompt: string, tags: TagDefinition[], limit = 20) {
  const lexical = ragSearchRelevantTags(prompt, tags, limit * 2);
  try {
    const db = getPool();
    if (!db || !(await initVectorStore())) return { tags: lexical, mode: "lexical_fallback" as const };
    const [queryVector] = await embed([prompt]);
    const rows = await db.query<{ tag_code: string; similarity: number }>(`SELECT e.tag_code,1-(e.embedding <=> $1::extensions.vector) similarity
      FROM agent_tag_embeddings_daily e JOIN agent_tag_embedding_snapshots s USING(snapshot_date)
      WHERE s.status='active' AND s.snapshot_date=$2 AND e.embedding_model=$3 AND e.tag_code=ANY($4::text[])
      ORDER BY e.embedding <=> $1::extensions.vector LIMIT $5`,
      [vectorLiteral(queryVector), currentSnapshotDate(), embeddingModel, tags.map((tag) => tag.tagCode), limit * 2]);
    if (rows.rows.length === 0) throw new Error("today_snapshot_unavailable");
    const vectorRank = new Map(rows.rows.map((row, index) => [row.tag_code, { rank: index + 1, similarity: Number(row.similarity) }]));
    const lexicalRank = new Map(lexical.map((tag, index) => [tag.tagCode, index + 1]));
    const byCode = new Map(tags.map((tag) => [tag.tagCode, tag]));
    const candidates = new Set([...vectorRank.keys(), ...lexicalRank.keys()]);
    const ranked = [...candidates].map((tagCode) => ({ tag: byCode.get(tagCode), score: (vectorRank.has(tagCode) ? .7/(60+vectorRank.get(tagCode)!.rank) : 0)+(lexicalRank.has(tagCode) ? .3/(60+lexicalRank.get(tagCode)!) : 0), similarity: vectorRank.get(tagCode)?.similarity ?? 0 }))
      .filter((item): item is { tag: TagDefinition; score: number; similarity: number } => Boolean(item.tag))
      .sort((a,b) => b.score-a.score || b.similarity-a.similarity).slice(0,limit);
    return { tags: ranked.map((item) => item.tag), mode: "hybrid_vector" as const };
  } catch (error) {
    recordDegradation("embedding", error instanceof Error ? error.message : "unknown_error");
    return { tags: lexical, mode: "lexical_fallback" as const };
  }
}
