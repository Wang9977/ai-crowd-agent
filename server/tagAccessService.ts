import { authorizedTagCatalog } from "../src/agent/data/catalog";
import type { TagAccessContext, TagDefinition } from "../src/agent/types";
import { fetchWithPolicy, recordDegradation } from "./runtimePolicy";
import { retrieveAuthorizedTags } from "./vectorTagStore";

const DEFAULT_PROMPT_TAG_LIMIT = 20;
const DEFAULT_DIRECT_PROMPT_THRESHOLD = 0;

function normalizeTagPayload(payload: unknown): TagDefinition[] {
  if (Array.isArray(payload)) return payload as TagDefinition[];
  if (payload && typeof payload === "object" && Array.isArray((payload as { tags?: unknown }).tags)) {
    return (payload as { tags: TagDefinition[] }).tags;
  }
  return [];
}

async function fetchAuthorizedTagsFromApi(userId: string, sceneId: string) {
  const endpoint = process.env.TAG_AUTH_API_URL;
  if (!endpoint) return { tags: authorizedTagCatalog, source: "local" as const };

  const url = new URL(endpoint);
  url.searchParams.set("userId", userId);
  url.searchParams.set("sceneId", sceneId);

  const response = await fetchWithPolicy("tag_auth", url, {
    headers: {
      Accept: "application/json",
      ...(process.env.TAG_AUTH_API_TOKEN ? { Authorization: `Bearer ${process.env.TAG_AUTH_API_TOKEN}` } : {}),
    },
  });

  if (!response.ok) {
    throw new Error(`tag auth api failed: ${response.status} ${response.statusText}`);
  }

  const tags = normalizeTagPayload(await response.json());
  return { tags, source: "api" as const };
}

function uniqueTags(tags: TagDefinition[]) {
  return [...new Map(tags.map((tag) => [tag.tagCode, tag])).values()];
}

export async function prepareTagAccessContext(input: string, userId: string, sceneId: string): Promise<TagAccessContext> {
  const promptTagLimit = Number(process.env.TAG_PROMPT_TOP_K ?? DEFAULT_PROMPT_TAG_LIMIT);
  const directPromptThreshold = Number(process.env.TAG_PROMPT_ALL_THRESHOLD ?? DEFAULT_DIRECT_PROMPT_THRESHOLD);
  let access;
  try {
    access = await fetchAuthorizedTagsFromApi(userId, sceneId);
  } catch (error) {
    recordDegradation("tag_auth", error instanceof Error ? error.message : "unknown_error");
    access = { tags: [], source: "api" as const };
  }
  const { tags, source } = access;
  const authorizedTags = uniqueTags(tags);
  const useAllAuthorized = authorizedTags.length <= directPromptThreshold;
  const retrieval = useAllAuthorized
    ? { tags: authorizedTags, mode: "all_authorized" as const }
    : await retrieveAuthorizedTags(input, authorizedTags, promptTagLimit);
  const candidateTags = retrieval.tags;

  return {
    authorizedTags,
    candidateTags,
    promptTags: useAllAuthorized ? authorizedTags : candidateTags,
    strategy: retrieval.mode,
    source,
    totalAuthorized: authorizedTags.length,
    promptTagLimit,
  };
}
