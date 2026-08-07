import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { modelCrowdCapabilities, presetCrowdSkills } from "../src/agent/data/catalog";
import { estimateCrowdSize } from "../src/agent/services/crowdService";
import { runModelCrowdAgent } from "../src/agent/subagents/modelCrowdAgent";
import { runPresetCrowdSkillAgent } from "../src/agent/subagents/presetCrowdSkillAgent";
import { runTagCrowdAgent } from "../src/agent/subagents/tagCrowdAgent";
import type { AgentRequest, AgentTraceStep, CrowdIntent, MainAgentResult, SubAgentResult } from "../src/agent/types";
import { includesAny } from "../src/agent/utils/text";
import { normalizeWithLLM } from "./llmClient";

type EmitEvent = (event: { event: "state" | "component" | "token" | "trace"; data: unknown }) => void;

function mockDelay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const GraphState = Annotation.Root({
  input: Annotation<string>({
    reducer: (_left, right) => right,
    default: () => "",
  }),
  context: Annotation<string>({
    reducer: (_left, right) => right,
    default: () => "",
  }),
  finalInput: Annotation<string>({
    reducer: (_left, right) => right,
    default: () => "",
  }),
  userId: Annotation<string>({
    reducer: (_left, right) => right,
    default: () => "operator_lucas",
  }),
  sceneId: Annotation<string>({
    reducer: (_left, right) => right,
    default: () => "retail_marketing",
  }),
  intent: Annotation<CrowdIntent>({
    reducer: (_left, right) => right,
    default: () => "unknown",
  }),
  intentLabel: Annotation<string>({
    reducer: (_left, right) => right,
    default: () => "待澄清",
  }),
  llmReasoning: Annotation<string>({
    reducer: (_left, right) => right,
    default: () => "",
  }),
  subResult: Annotation<SubAgentResult | null>({
    reducer: (_left, right) => right,
    default: () => null,
  }),
  result: Annotation<MainAgentResult | null>({
    reducer: (_left, right) => right,
    default: () => null,
  }),
  trace: Annotation<AgentTraceStep[]>({
    reducer: (left, right) => [...left, ...right],
    default: () => [],
  }),
});

function classifyIntent(input: string): CrowdIntent {
  if (!input.trim()) return "unknown";
  if (modelCrowdCapabilities.some((item) => includesAny(input, [item.label, ...item.aliases, "模型", "算法", "预测"]))) {
    return "model_crowd";
  }
  if (presetCrowdSkills.some((item) => includesAny(input, [item.label, ...item.aliases]))) {
    return "preset_skill";
  }
  if (includesAny(input, ["圈", "人群", "用户", "会员", "浏览", "购买", "加购", "偏好", "活跃", "城市", "品类"])) {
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

function unknownResult(input: string): SubAgentResult {
  return {
    handledBy: "unknown",
    answer: "请描述你想圈选的人群目标，例如：近 60 天浏览但近 30 天未购买小米手机的用户。",
    dsl: [],
    conditions: [],
    protocol: [],
    missingSlots: input ? ["合法圈人意图"] : ["圈选目标"],
    ui: [{ componentType: "slotQuestion", payload: { missingSlots: ["圈选目标"] } }],
    trace: [],
  };
}

function toRequest(state: typeof GraphState.State): AgentRequest {
  return {
    input: state.finalInput || state.input,
    userId: state.userId,
    sceneId: state.sceneId,
    llmNormalizedInput: state.finalInput,
  };
}

function buildFinalResult(state: typeof GraphState.State): MainAgentResult {
  const subResult = state.subResult ?? unknownResult(state.finalInput || state.input);
  const canCreate = subResult.missingSlots.length === 0 && (subResult.protocol.length > 0 || state.intent !== "tag_crowd");
  const estimatedUsers = estimateCrowdSize(subResult.protocol);

  return {
    ...subResult,
    intent: state.intent,
    intentLabel: state.intentLabel,
    needConfirm: true,
    canCreate,
    warnings: canCreate ? [] : ["不会静默创建人群，需要用户补充或确认。"],
    ui: [
      {
        componentType: "intentCard",
        payload: { intent: state.intent, route: state.intentLabel, estimatedUsers, creation: null },
      },
      ...subResult.ui,
    ],
    trace: [...state.trace, ...subResult.trace],
    structuredOutput: {
      intent: state.intent,
      route: state.intentLabel,
      needConfirm: true,
      dsl: subResult.dsl,
      protocol: subResult.protocol,
      missingSlots: subResult.missingSlots,
    },
  };
}

export function createCrowdAgentGraph(emit: EmitEvent) {
  const graph = new StateGraph(GraphState)
    .addNode("llmNormalize", async (state) => {
      emit({
        event: "state",
        data: {
          status: "input-streaming",
          label: "语义归一化中",
          description: "大模型正在流式生成归一化参数，前端可渲染 Reasoning/Tool 的 input-streaming 状态。",
        },
      });
      emit({
        event: "component",
        data: {
          id: "llm-normalize",
          type: "tool",
          label: "normalizeWithLLM",
          status: "input-streaming",
          input: { input: state.input, context: state.context || "无" },
          steps: [
            { title: "创建 tool call 请求", status: "complete" },
            { title: "流式生成归一化参数", status: "active" },
            { title: "返回 normalizedInput", status: "pending" },
          ],
        },
      });
      await mockDelay(300);
      const normalized = await normalizeWithLLM(state.input, state.context, (token) => {
        emit({ event: "token", data: { token } });
      });
      emit({
        event: "component",
        data: {
          id: "llm-normalize",
          type: "tool",
          label: "normalizeWithLLM",
          status: "input-available",
          input: { input: state.input, context: state.context || "无" },
          output: { normalizedInput: normalized.normalizedInput, reasoning: normalized.reasoning },
          steps: [
            { title: "创建 tool call 请求", status: "complete" },
            { title: "参数接收完成", status: "complete" },
            { title: "返回 normalizedInput", status: "active" },
          ],
        },
      });
      await mockDelay(220);
      const trace = {
        agent: "MainAgent" as const,
        node: "LangGraph / 大模型语义归一化",
        status: normalized.usedModel ? ("success" as const) : ("warning" as const),
        detail: normalized.reasoning,
      };
      emit({ event: "trace", data: trace });
      return {
        finalInput: normalized.normalizedInput,
        llmReasoning: normalized.reasoning,
        trace: [trace],
      };
    })
    .addNode("routeIntent", async (state) => {
      emit({
        event: "state",
        data: {
          status: "running",
          label: "路由判断中",
          description: "MainAgent 正在根据归一化输入选择对应子 Agent。",
        },
      });
      await mockDelay(240);
      const intent = classifyIntent(state.finalInput || state.input);
      const trace = {
        agent: "MainAgent" as const,
        node: "LangGraph / 意图识别与条件路由",
        status: intent === "unknown" ? ("warning" as const) : ("success" as const),
        detail: intent === "unknown" ? "未识别到明确圈人意图" : `路由到${intentLabel(intent)}`,
      };
      emit({
        event: "component",
        data: {
          id: "plan",
          type: "plan",
          label: "执行计划",
          status: "active",
          steps: [
            { title: "语义归一化", status: "complete" },
            { title: "意图识别与条件路由", status: "complete" },
            { title: `路由到：${intentLabel(intent)}`, status: "active" },
            { title: "输出协议和确认组件", status: "pending" },
          ],
        },
      });
      emit({ event: "trace", data: trace });
      return {
        intent,
        intentLabel: intentLabel(intent),
        trace: [trace],
      };
    })
    .addNode("tagCrowdAgent", async (state) => {
      emit({
        event: "component",
        data: {
          id: "sub-agent",
          type: "tool",
          label: "TagCrowdAgent",
          status: "running",
          input: { request: state.finalInput || state.input },
        },
      });
      const subResult = await runTagCrowdAgent(toRequest(state));
      emit({
        event: "component",
        data: {
          id: "sub-agent",
          type: "tool",
          label: "TagCrowdAgent",
          status: "output-available",
          input: { request: state.finalInput || state.input },
          output: { conditions: subResult.conditions.length, missingSlots: subResult.missingSlots },
        },
      });
      return { subResult };
    })
    .addNode("modelCrowdAgent", async (state) => {
      emit({
        event: "component",
        data: {
          id: "sub-agent",
          type: "tool",
          label: "ModelCrowdAgent",
          status: "running",
          input: { request: state.finalInput || state.input },
        },
      });
      const subResult = await runModelCrowdAgent(toRequest(state));
      emit({
        event: "component",
        data: {
          id: "sub-agent",
          type: "tool",
          label: "ModelCrowdAgent",
          status: subResult.missingSlots.length ? "output-error" : "output-available",
          input: { request: state.finalInput || state.input },
          output: { protocolNodes: subResult.protocol.length, missingSlots: subResult.missingSlots },
        },
      });
      return { subResult };
    })
    .addNode("presetCrowdSkillAgent", async (state) => {
      emit({
        event: "component",
        data: {
          id: "sub-agent",
          type: "tool",
          label: "PresetCrowdSkillAgent",
          status: "running",
          input: { request: state.finalInput || state.input },
        },
      });
      const subResult = await runPresetCrowdSkillAgent(toRequest(state));
      emit({
        event: "component",
        data: {
          id: "sub-agent",
          type: "tool",
          label: "PresetCrowdSkillAgent",
          status: subResult.missingSlots.length ? "output-error" : "output-available",
          input: { request: state.finalInput || state.input },
          output: { protocolNodes: subResult.protocol.length, missingSlots: subResult.missingSlots },
        },
      });
      return { subResult };
    })
    .addNode("unknownAgent", async (state) => {
      emit({
        event: "component",
        data: {
          id: "sub-agent",
          type: "tool",
          label: "UnknownAgent",
          status: "output-error",
          input: { request: state.finalInput || state.input },
          output: { missingSlots: ["合法圈人意图"] },
        },
      });
      return { subResult: unknownResult(state.finalInput || state.input) };
    })
    .addNode("finalize", async (state) => {
      const result = buildFinalResult(state);
      emit({
        event: "component",
        data: {
          id: "plan",
          type: "plan",
          label: "执行计划",
          status: result.canCreate ? "output-available" : "output-error",
          steps: [
            { title: "语义归一化", status: "complete" },
            { title: "意图识别与条件路由", status: "complete" },
            { title: "子 Agent 解析", status: "complete" },
            { title: result.canCreate ? "输出协议和确认组件" : "输出追问组件", status: "complete" },
          ],
        },
      });
      return { result };
    })
    .addEdge(START, "llmNormalize")
    .addEdge("llmNormalize", "routeIntent")
    .addConditionalEdges(
      "routeIntent",
      (state) => state.intent,
      {
        tag_crowd: "tagCrowdAgent",
        model_crowd: "modelCrowdAgent",
        preset_skill: "presetCrowdSkillAgent",
        unknown: "unknownAgent",
      },
    )
    .addEdge("tagCrowdAgent", "finalize")
    .addEdge("modelCrowdAgent", "finalize")
    .addEdge("presetCrowdSkillAgent", "finalize")
    .addEdge("unknownAgent", "finalize")
    .addEdge("finalize", END);

  return graph.compile();
}

export async function runCrowdAgentGraph(
  request: { input: string; context: string; userId: string; sceneId: string },
  emit: EmitEvent,
) {
  const graph = createCrowdAgentGraph(emit);
  const output = await graph.invoke(request);
  if (!output.result) {
    throw new Error("LangGraph finished without result");
  }
  return output.result;
}
