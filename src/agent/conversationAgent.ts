import { runMainCrowdAgent } from "./mainAgent";
import type { AgentSessionState, ChatMessage } from "./types";

function makeMessage(role: ChatMessage["role"], content: string, result?: ChatMessage["result"]): ChatMessage {
  return {
    id: `msg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    role,
    content,
    createdAt: Date.now(),
    result,
  };
}

function shouldMergeWithPrevious(state: AgentSessionState, input: string) {
  if (!state.latestResult || state.pendingSlots.length === 0) return false;
  if (input.length <= 24) return true;
  return !/[圈找创建筛选人群用户]/.test(input);
}

function mergeInput(state: AgentSessionState, input: string) {
  if (!shouldMergeWithPrevious(state, input)) return input;
  return `${state.workingInput}，补充条件：${input}`;
}

function buildAssistantReply(result: Awaited<ReturnType<typeof runMainCrowdAgent>>) {
  if (result.missingSlots.length > 0) {
    return `${result.answer}\n需要补充：${result.missingSlots.join("、")}。`;
  }
  if (result.intent === "tag_crowd") {
    return `${result.answer}\n我已经返显逻辑树和标签条件，确认后可以创建人群。`;
  }
  return result.answer;
}

export function createAgentSession(userId = "operator_lucas", sceneId = "retail_marketing"): AgentSessionState {
  return {
    sessionId: `session_${Date.now().toString(36)}`,
    userId,
    sceneId,
    messages: [
      makeMessage(
        "assistant",
        "你好，我是 AI 圈人 Agent。你可以直接描述人群目标，例如：近 60 天浏览但近 30 天未购买小米手机的用户。",
      ),
    ],
    workingInput: "",
    pendingSlots: [],
    latestResult: null,
    activeTraceId: undefined,
    traces: [],
  };
}

export async function sendAgentMessage(state: AgentSessionState, input: string): Promise<AgentSessionState> {
  const trimmed = input.trim();
  if (!trimmed) return state;

  const workingInput = mergeInput(state, trimmed);
  const result = await runMainCrowdAgent({
    input: workingInput,
    userId: state.userId,
    sceneId: state.sceneId,
  });

  const messages = [
    ...state.messages,
    makeMessage("user", trimmed),
    makeMessage("assistant", buildAssistantReply(result), result),
  ];

  return {
    ...state,
    messages,
    workingInput,
    pendingSlots: result.missingSlots,
    latestResult: result,
    activeTraceId: state.activeTraceId,
    traces: state.traces,
  };
}
