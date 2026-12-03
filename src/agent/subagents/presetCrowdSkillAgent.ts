import { presetCrowdSkills } from "../data/catalog";
import type { AgentRequest, SubAgentResult } from "../types";
import { includesAny } from "../utils/text";

export async function runPresetCrowdSkillAgent(request: AgentRequest): Promise<SubAgentResult> {
  const skill = presetCrowdSkills.find((item) => includesAny(request.input, [item.label, ...item.aliases]));

  return {
    handledBy: "preset_skill",
    answer: skill ? `已命中${skill.label}，将复用沉淀好的高频圈人 Skill。` : "未命中固定标签组合 Skill。",
    dsl: [],
    conditions: [],
    condition: [],
    protocol: [],
    missingSlots: skill ? [] : ["固定组合名称"],
    ui: [
      {
        componentType: skill ? "confirmPanel" : "slotQuestion",
        payload: {
          skill,
          title: "固定标签组合 Skill",
        },
      },
    ],
    trace: [
      {
        agent: "PresetCrowdSkillAgent",
        node: "Skills 调用链路",
        status: skill ? "success" : "warning",
        detail: skill ? `命中${skill.description}` : "没有匹配到可复用 Skill，建议回退标签圈人",
      },
    ],
  };
}
