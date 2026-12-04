import type { AgentRequest, CrowdIntent, MainAgentResult } from "./types";
import { modelCrowdCapabilities, presetCrowdSkills } from "./data/catalog";
import { estimateCrowdSize } from "./services/crowdService";
import { validateAgentResult } from "./services/resultPolicy";
import { runModelCrowdAgent } from "./subagents/modelCrowdAgent";
import { runPresetCrowdSkillAgent } from "./subagents/presetCrowdSkillAgent";
import { runTagCrowdAgent, type TagCrowdAgentOptions } from "./subagents/tagCrowdAgent";
import { includesAny } from "./utils/text";

function classifyIntent(input: string): CrowdIntent {
  if (!input.trim()) return "unknown";
  if (modelCrowdCapabilities.some((item) => includesAny(input, [item.label, ...item.aliases, "模型", "算法", "预测"]))) {
    return "model_crowd";
  }
  if (presetCrowdSkills.some((item) => includesAny(input, [item.label, ...item.aliases]))) {
    return "preset_skill";
  }
  if (includesAny(input, ["圈选", "圈一批", "创建人群", "新建人群", "找一批", "筛选", "人群", "浏览", "购买", "加购", "偏好", "活跃", "城市", "品类", "手机"])) {
    return "tag_crowd";
  }
  return "unknown";
}

function intentLabel(intent: CrowdIntent) {
  return {
    tag_crowd: "标签圈人子 Agent",
    model_crowd: "算法模型圈人子 Agent",
    preset_skill: "固定标签组合 Skill Agent",
    unknown: "闲聊回复",
  }[intent];
}

export async function runMainCrowdAgent(request: AgentRequest, tagOptions: TagCrowdAgentOptions = {}): Promise<MainAgentResult> {
  const started = performance.now();
  const intent = classifyIntent(request.input);
  const routeTrace = {
    agent: "MainAgent" as const,
    node: "意图识别与子 Agent 路由",
    status: intent === "unknown" ? ("warning" as const) : ("success" as const),
    detail: intent === "unknown" ? "未识别到明确圈人意图" : `路由到${intentLabel(intent)}`,
    durationMs: Math.round(performance.now() - started),
  };

  const subResult =
    intent === "model_crowd"
      ? await runModelCrowdAgent(request)
      : intent === "preset_skill"
        ? await runPresetCrowdSkillAgent(request)
        : intent === "tag_crowd"
          ? await runTagCrowdAgent(request, tagOptions)
          : {
              handledBy: "unknown" as const,
              answer: "你好，我是 AI 圈人 Agent。你可以问我有哪些功能，也可以直接描述想创建的人群需求。",
              dsl: [],
              conditions: [],
              condition: [],
              protocol: [],
              missingSlots: [],
              ui: [{ componentType: "resultCard" as const, payload: { title: "闲聊回复", input: request.input } }],
              trace: [
                {
                  agent: "ChatAgent" as const,
                  node: "非圈人需求闲聊回复",
                  status: "warning" as const,
                  detail: "本地备用链路未识别为创建人群需求，返回通用助手回复。",
                },
              ],
            };

  const validation = validateAgentResult(intent, subResult);
  const estimatedUsers = estimateCrowdSize(subResult.protocol);

  return {
    ...subResult,
    intent,
    intentLabel: intentLabel(intent),
    needConfirm: intent !== "unknown",
    canCreate: validation.canCreate,
    warnings: validation.warnings,
    ui: [
      {
        componentType: "intentCard",
        payload: { intent, route: intentLabel(intent), estimatedUsers, creation: null },
      },
      ...subResult.ui,
    ],
    trace: [routeTrace, ...subResult.trace],
    structuredOutput: {
      intent,
      route: intentLabel(intent),
      needConfirm: intent !== "unknown",
      dsl: subResult.dsl,
      condition: subResult.condition,
      protocol: subResult.protocol,
      missingSlots: subResult.missingSlots,
    },
  };
}

export const crowdAgentSamples = [
  "圈选近60天浏览但近30天未购买小米手机的用户",
  "帮我找一线城市、A/B级、母婴偏好的高价值用户",
  "用流失预测模型圈一批高风险用户，阈值80%",
  "创建一个复购人群",
];
