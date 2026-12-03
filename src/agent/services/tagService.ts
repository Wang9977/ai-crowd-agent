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

function scoreTagRelevance(prompt: string, tag: TagDefinition) {
  const fields = [tag.label, ...tag.aliases, tag.description];
  return fields.reduce((score, field) => (includesAny(prompt, [field]) ? score + 1 : score), 0);
}

// RAG 召回相关标签：只在传入的授权标签集合内召回，再用历史规则补一个兜底候选。
export function ragSearchRelevantTags(prompt: string, tags: TagDefinition[], limit = 20) {
  const lexicalMatches = tags
    .map((tag) => ({ tag, score: scoreTagRelevance(prompt, tag) }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score)
    .map((item) => item.tag);
  const historicalRule = recallHistoricalRule(prompt);
  const historicalTag = historicalRule ? tags.find((tag) => tag.tagCode === historicalRule.tagCode) : null;
  const merged = [...lexicalMatches, ...(historicalTag ? [historicalTag] : [])];

  return [...new Map(merged.map((tag) => [tag.tagCode, tag])).values()].slice(0, limit);
}

// 召回历史规则
export function recallHistoricalRule(context: string) {
  return historicalRuleKnowledgeBase.find((item) => includesAny(context, item.keywords)) ?? null;
}
