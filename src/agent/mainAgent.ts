import type { AgentRequest, CrowdIntent, MainAgentResult } from "./types";
import { modelCrowdCapabilities, presetCrowdSkills } from "./data/catalog";
import { estimateCrowdSize } from "./services/crowdService";
import { runModelCrowdAgent } from "./subagents/modelCrowdAgent";
import { runPresetCrowdSkillAgent } from "./subagents/presetCrowdSkillAgent";
import { runTagCrowdAgent } from "./subagents/tagCrowdAgent";
import { includesAny } from "./utils/text";

function classifyIntent(input: string): CrowdIntent {
  if (!input.trim()) return "unknown";
  if (modelCrowdCapabilities.some((item) => includesAny(input, [item.label, ...item.aliases, "模型", "算法", "预测"]))) {
    return "model_crowd";
  }
  if (presetCrowdSkills.some((item) => includesAny(input, [item.label, ...item.aliases]))) {
    return "preset_skill";
  }
  if (includesAny(input, ["圈", "人群", "用户", "会员", "浏览", "购买", "加购", "偏好", "活跃", "城市"])) {
    return "tag_crowd";
  }
  return "unknown";
}

function intentLabel(intent: CrowdIntent) {
  return {
    tag_crowd: "标签圈人子 Agent",
    model_crowd: "算法模型圈人子 Agent",
    preset_skill: "固定标签组合 Skill Agent",
    unknown: "待澄清",
  }[intent];
}

export async function runMainCrowdAgent(request: AgentRequest): Promise<MainAgentResult> {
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
          ? await runTagCrowdAgent(request)
          : {
              handledBy: "unknown" as const,
              answer: "请描述你想圈选的人群目标，例如：近 60 天浏览但近 30 天未购买小米手机的用户。",
              dsl: [],
              conditions: [],
              protocol: [],
              missingSlots: ["圈选目标"],
              ui: [{ componentType: "slotQuestion" as const, payload: { missingSlots: ["圈选目标"] } }],
              trace: [],
            };

  const canCreate = subResult.missingSlots.length === 0 && (subResult.protocol.length > 0 || intent !== "tag_crowd");
  const estimatedUsers = estimateCrowdSize(subResult.protocol);

  return {
    ...subResult,
    intent,
    intentLabel: intentLabel(intent),
    needConfirm: true,
    canCreate,
    warnings: canCreate ? [] : ["不会静默创建人群，需要用户补充或确认。"],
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
      needConfirm: true,
      dsl: subResult.dsl,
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
