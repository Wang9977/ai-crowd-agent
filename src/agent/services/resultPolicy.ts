import type { CrowdIntent, SubAgentResult, TagDefinition } from "../types";

export interface ResultValidation {
  canCreate: boolean;
  warnings: string[];
}

export function validateAgentResult(
  intent: CrowdIntent,
  result: SubAgentResult,
  options: { lowConfidenceThreshold?: number; authorizedTags?: TagDefinition[] } = {},
): ResultValidation {
  if (intent === "unknown") return { canCreate: false, warnings: [] };

  const warnings: string[] = [];
  const lowConfidenceThreshold = options.lowConfidenceThreshold ?? 0;
  const lowConfidenceConditions = result.conditions.filter((condition) => condition.confidence < lowConfidenceThreshold);
  const authorizedCodes = options.authorizedTags ? new Set(options.authorizedTags.map((tag) => tag.tagCode)) : null;
  const unauthorizedConditions = authorizedCodes
    ? result.conditions.filter((condition) => !authorizedCodes.has(condition.tagCode))
    : [];

  if (result.missingSlots.length > 0) warnings.push("不会静默创建人群，需要用户补充或确认。");
  if (intent === "tag_crowd" && result.protocol.length === 0) warnings.push("未生成可执行的标签协议。");
  if (lowConfidenceConditions.length > 0) {
    warnings.push(`${lowConfidenceConditions.length} 个条件置信度低于 ${lowConfidenceThreshold}，需要人工确认。`);
  }
  if (unauthorizedConditions.length > 0) warnings.push("协议包含未授权标签，已阻止创建。");

  return {
    canCreate:
      result.missingSlots.length === 0 &&
      (intent !== "tag_crowd" || result.protocol.length > 0) &&
      lowConfidenceConditions.length === 0 &&
      unauthorizedConditions.length === 0,
    warnings,
  };
}
