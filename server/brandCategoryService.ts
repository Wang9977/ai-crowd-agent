import type { BehaviorDimensionResolution } from "../src/agent/types";
import { includesAny } from "../src/agent/utils/text";
import { fetchWithPolicy, recordDegradation } from "./runtimePolicy";

const localBrandCategoryCatalog = [
  {
    keywords: ["小米", "手机"],
    result: {
      dimension: 2,
      brandCode: 11,
      brandName: "小米",
      cateName: "电子>手机>手机",
      cateCode: "123_23_1243",
    },
  },
  {
    keywords: ["苹果", "iphone", "手机"],
    result: {
      dimension: 2,
      brandCode: 12,
      brandName: "苹果",
      cateName: "电子>手机>手机",
      cateCode: "123_23_1243",
    },
  },
  {
    keywords: ["华为", "手机"],
    result: {
      dimension: 2,
      brandCode: 13,
      brandName: "华为",
      cateName: "电子>手机>手机",
      cateCode: "123_23_1243",
    },
  },
] satisfies Array<{ keywords: string[]; result: Required<BehaviorDimensionResolution> }>;

function normalizePayload(payload: unknown): BehaviorDimensionResolution | null {
  if (!payload || typeof payload !== "object") return null;
  const value = "data" in payload && (payload as { data?: unknown }).data ? (payload as { data: unknown }).data : payload;
  if (!value || typeof value !== "object") return null;
  return value as BehaviorDimensionResolution;
}

function resolveLocalBrandCategory(context: string) {
  const matched = localBrandCategoryCatalog.find((item) => item.keywords.every((keyword) => includesAny(context, [keyword])));
  return matched?.result ?? null;
}

export async function resolveBrandCategory(
  context: string,
  userId: string,
  sceneId: string,
): Promise<BehaviorDimensionResolution | null> {
  const endpoint = process.env.BRAND_CATEGORY_API_URL;
  if (!endpoint) return resolveLocalBrandCategory(context);

  const url = new URL(endpoint);
  url.searchParams.set("query", context);
  url.searchParams.set("userId", userId);
  url.searchParams.set("sceneId", sceneId);

  let response: Response;
  try {
    response = await fetchWithPolicy("brand_category", url, {
    headers: {
      Accept: "application/json",
      ...(process.env.BRAND_CATEGORY_API_TOKEN ? { Authorization: `Bearer ${process.env.BRAND_CATEGORY_API_TOKEN}` } : {}),
    },
    });
  } catch (error) {
    recordDegradation("brand_category", error instanceof Error ? error.message : "unknown_error");
    return null;
  }

  if (!response.ok) {
    throw new Error(`brand category api failed: ${response.status} ${response.statusText}`);
  }

  return normalizePayload(await response.json());
}
