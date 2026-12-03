import { authorizedTagCatalog } from "../src/agent/data/catalog";
import type { TagDefinition } from "../src/agent/types";
import { fetchWithPolicy } from "./runtimePolicy";
import { currentSnapshotDate, rebuildDailyTagVectorSnapshot } from "./vectorTagStore";

let running: Promise<{ snapshotDate: string; tagCount: number }> | null = null;
let lastTriggeredDate = "";

function normalizeTags(payload: unknown): TagDefinition[] {
  if (Array.isArray(payload)) return payload as TagDefinition[];
  if (payload && typeof payload === "object" && Array.isArray((payload as { tags?: unknown }).tags)) return (payload as { tags: TagDefinition[] }).tags;
  return [];
}

async function fetchFullTagCatalog() {
  const endpoint = process.env.TAG_CATALOG_API_URL;
  if (!endpoint) return authorizedTagCatalog;
  const response = await fetchWithPolicy("tag_catalog", endpoint, {
    headers: { Accept: "application/json", ...(process.env.TAG_CATALOG_API_TOKEN ? { Authorization: `Bearer ${process.env.TAG_CATALOG_API_TOKEN}` } : {}) },
  });
  if (!response.ok) throw new Error(`tag_catalog_api_failed_${response.status}`);
  const tags = normalizeTags(await response.json());
  if (tags.length === 0) throw new Error("empty_tag_catalog_response");
  return tags;
}

export function runDailyRagSync() {
  if (running) return running;
  running = fetchFullTagCatalog().then((tags) => rebuildDailyTagVectorSnapshot(tags)).finally(() => { running = null; });
  return running;
}

function localTimeParts(now = new Date()) {
  return Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: process.env.RAG_SYNC_TIMEZONE ?? "Asia/Shanghai", hour12: false,
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(now).map((part) => [part.type, part.value]));
}

/** In long-running Node deployments, trigger once during the 02:00 minute in the configured timezone. */
export function startDailyRagScheduler() {
  const timer = setInterval(() => {
    const parts = localTimeParts();
    const date = currentSnapshotDate();
    if (parts.hour === "02" && parts.minute === "00" && lastTriggeredDate !== date) {
      lastTriggeredDate = date;
      void runDailyRagSync().catch((error) => console.error("Daily RAG sync failed:", error));
    }
  }, 30_000);
  timer.unref();
  return timer;
}
