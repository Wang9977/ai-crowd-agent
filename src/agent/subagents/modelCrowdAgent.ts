import { modelCrowdCapabilities } from "../data/catalog";
import type { AgentRequest, SubAgentResult } from "../types";
import { includesAny } from "../utils/text";

export async function runModelCrowdAgent(request: AgentRequest): Promise<SubAgentResult> {
  const model = modelCrowdCapabilities.find((item) => includesAny(request.input, [item.label, ...item.aliases]));
  const missingSlots = [model ? "" : "模型名称", request.input.includes("%") || /\d/.test(request.input) ? "" : "阈值"]
    .filter(Boolean);

  return {
    handledBy: "model_crowd",
    answer: missingSlots.length > 0 ? "已进入算法模型圈人链路，需要补充模型参数。" : "已生成算法模型人群任务，请确认阈值后创建。",
    dsl: [],
    conditions: [],
    condition: [],
    protocol: [],
    missingSlots,
    ui: [
      {
        componentType: missingSlots.length > 0 ? "slotQuestion" : "confirmPanel",
        payload: {
          model,
          missingSlots,
          title: "算法模型圈人",
        },
      },
    ],
    trace: [
      {
        agent: "ModelCrowdAgent",
        node: "模型能力匹配",
        status: model ? "success" : "warning",
        detail: model ? `命中${model.label}` : "未命中明确模型能力",
      },
    ],
  };
}
