import { authorizedTagCatalog, historicalRuleKnowledgeBase } from "../data/catalog";
import type { TagDefinition } from "../types";
import { includesAny } from "../utils/text";

// 获取有权限的标签
export function getAuthorizedTags(_userId: string, _sceneId: string) {
  return authorizedTagCatalog;
}

// 匹配有权限的标签
export function matchAuthorizedTag(context: string, tags: TagDefinition[]) {
  return tags.find((tag) => includesAny(context, [tag.label, ...tag.aliases])) ?? null;
}

// RAG 召回相关标签：先按授权标签库召回，再用历史规则补一个兜底候选。
export function ragSearchRelevantTags(prompt: string, tags: TagDefinition[]) {
  const lexicalMatches = tags.filter((tag) => includesAny(prompt, [tag.label, ...tag.aliases, tag.description]));
  const historicalRule = recallHistoricalRule(prompt);
  const historicalTag = historicalRule ? tags.find((tag) => tag.tagCode === historicalRule.tagCode) : null;
  const merged = [...lexicalMatches, ...(historicalTag ? [historicalTag] : [])];

  return [...new Map(merged.map((tag) => [tag.tagCode, tag])).values()];
}

// 召回历史规则
export function recallHistoricalRule(context: string) {
  return historicalRuleKnowledgeBase.find((item) => includesAny(context, item.keywords)) ?? null;
}
