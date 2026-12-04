import { createAgentSession } from "./conversationAgent";
import { runMainCrowdAgent } from "./mainAgent";
import type { AgentChatPayload, AgentHistoryPayload, AgentSSEEvent } from "./sseClient";
import type { AgentSessionState, AgentWorkflowTrace, BehaviorDimensionResolution } from "./types";

const demoBrands = [
  { name: "小米", code: 11 },
  { name: "华为", code: 13 },
  { name: "苹果", code: 12 },
];

function resolveMockDimension(context: string): Promise<BehaviorDimensionResolution | null> {
  const brand = demoBrands.find((item) => context.includes(item.name));
  if (brand && /手机|iphone/i.test(context)) {
    return Promise.resolve({
      dimension: 2,
      brandCode: brand.code,
      brandName: brand.name,
      cateName: "电子>手机>手机",
      cateCode: "123_23_1243",
    });
  }
  return Promise.resolve(null);
}

function mockWorkingInput(session: AgentSessionState, message: string) {
  const replacement = message.match(/(?:改成|改为|换成|换为)(小米|华为|苹果|iphone)/i);
  if (replacement && session.latestResult?.conditions.some((item) => item.params.brand)) {
    const brand = /iphone/i.test(replacement[1]) ? "苹果" : replacement[1];
    const targetIndex = message.match(/第(\d+)个条件/);
    if (targetIndex) {
      const target = session.latestResult.conditions[Number(targetIndex[1]) - 1];
      if (!target || !target.params.brand) throw new Error("未找到要修改的 Mock 品牌条件。");
      return session.latestResult.dsl.map((node) => {
        if (node.type === "operator") return { and: "且", or: "或", not: "排除" }[node.value];
        if (node.type !== "tag") throw new Error("Mock 不支持修改嵌套条件，请重新输入需求。");
        return node.id === target.nodeId ? node.context.replace(/小米|华为|苹果|iphone/gi, brand) : node.context;
      }).join(" ");
    }
    return session.workingInput.replace(/小米|华为|苹果|iphone/gi, brand);
  }
  if (session.pendingSlots.length && message.length <= 24 && !/创建|新建|圈选|找一批/.test(message)) {
    return `${session.workingInput} ${message}`;
  }
  return message;
}

function waitForFrame(signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, 60);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function createMockAgentApi() {
  const sessions = new Map<string, AgentSessionState>();
  const confirmations = new Map<string, { input: string; id: string }>();

  function principal(payload: AgentHistoryPayload) {
    return { userId: payload.userId ?? "operator_lucas", sceneId: payload.sceneId ?? "retail_marketing" };
  }

  function readSession(payload: AgentHistoryPayload) {
    const session = payload.sessionId ? sessions.get(payload.sessionId) : undefined;
    const { userId, sceneId } = principal(payload);
    if (session && (session.userId !== userId || session.sceneId !== sceneId)) {
      throw new Error("mock_session_forbidden");
    }
    return session;
  }

  return {
    async sendMessage(
      payload: AgentChatPayload,
      onEvent: (event: AgentSSEEvent) => void,
      options?: { signal?: AbortSignal },
    ) {
      const { signal } = options ?? {};
      signal?.throwIfAborted();
      const input = payload.message.trim();
      if (!input || input.length > 4000) throw new Error("Mock 输入须为 1–4000 个字符。");
      const { userId, sceneId } = principal(payload);
      const session = readSession(payload) ?? {
        ...createAgentSession(userId, sceneId),
        ...(payload.sessionId ? { sessionId: payload.sessionId } : {}),
      };
      async function emit(event: AgentSSEEvent) {
        await waitForFrame(signal);
        signal?.throwIfAborted();
        onEvent(event);
      }

      await emit({ event: "session", data: { sessionId: session.sessionId } });
      await emit({
        event: "state",
        data: { status: "running", label: "Mock 圈人演示", description: "浏览器本地模拟接口与事件流，不调用模型或后端。" },
      });
      await emit({
        event: "component",
        data: {
          id: "mock-plan",
          type: "plan",
          label: "Mock 执行计划",
          status: "running",
          steps: [
            { title: "使用本地示例标签目录", status: "completed" },
            { title: "解析条件和模拟品牌类目编码", status: "running" },
            { title: "返回演示协议（不创建真实人群）", status: "pending" },
          ],
        },
      });
      const workingInput = mockWorkingInput(session, input)
        .replace(/、/g, "，")
        .replace(/A\/B级，(母婴|美妆|数码|家电)偏好的高价值用户/g, "A/B级，$1偏好");
      const result = await runMainCrowdAgent(
        { input: workingInput, userId, sceneId },
        { resolveBehaviorDimension: resolveMockDimension },
      );
      result.answer = `【Mock 演示】${result.answer}`;
      result.warnings = ["所有标签、人数和任务结果均为本地演示数据，不执行 SQL，也不创建真实人群。", ...result.warnings];
      result.trace = result.trace.map((step) => ({
        ...step,
        node: `Mock / ${step.node}`,
        detail: `本地规则模拟，未调用 LLM、RAG 或远端工具。${step.detail}`,
      }));
      const traceId = `mock_trace_${crypto.randomUUID()}`;
      const now = Date.now();
      const trace: AgentWorkflowTrace = {
        traceId,
        mode: "create",
        originalInput: input,
        currentInput: workingInput,
        createdAt: now,
        updatedAt: now,
        nodes: [
          { nodeId: "route", nodeType: "routeIntent", label: "Mock 意图路由", input: workingInput, output: { intent: result.intent }, status: "completed", dependsOn: [] },
          { nodeId: "result", nodeType: "finalize", label: "Mock 协议输出", input: workingInput, output: { canCreate: result.canCreate }, status: "completed", dependsOn: ["route"] },
        ],
        edges: [{ from: "route", to: "result", reason: "本地规则演示" }],
        patchCommands: [],
      };
      const nextSession: AgentSessionState = {
        ...session,
        workingInput: result.intent === "unknown" ? session.workingInput : workingInput,
        pendingSlots: result.missingSlots,
        latestResult: result,
        activeTraceId: traceId,
        traces: [...session.traces, trace],
        messages: [
          ...session.messages,
          { id: crypto.randomUUID(), role: "user", content: input, createdAt: now, traceId },
          { id: crypto.randomUUID(), role: "assistant", content: result.answer, result, createdAt: now, traceId },
        ],
      };

      for (let i = 0; i < result.answer.length; i += 12) {
        await emit({ event: "token", data: { token: result.answer.slice(i, i + 12) } });
      }
      for (const step of result.trace) await emit({ event: "trace", data: step });
      await emit({
        event: "component",
        data: {
          id: "mock-plan",
          type: "plan",
          label: "Mock 执行计划",
          status: "output-available",
          steps: [
            { title: "使用本地示例标签目录", status: "completed" },
            { title: "解析条件和模拟品牌类目编码", status: "completed" },
            { title: "返回演示协议（不创建真实人群）", status: "completed" },
          ],
        },
      });
      await emit({
        event: "component",
        data: {
          id: "result",
          type: "result",
          label: "Mock 圈人结果",
          status: "output-available",
          output: { mock: true, intent: result.intent, condition: result.condition, missingSlots: result.missingSlots },
        },
      });
      await emit({
        event: "state",
        data: {
          status: result.missingSlots.length ? "needs-input" : "output-available",
          label: result.missingSlots.length ? "Mock 等待补充" : "Mock 结果已生成",
          description: result.missingSlots.length ? `请补充：${result.missingSlots.join("、")}` : result.answer,
        },
      });
      await waitForFrame(signal);
      signal?.throwIfAborted();
      sessions.set(session.sessionId, structuredClone(nextSession));
      confirmations.delete(session.sessionId);
      onEvent({ event: "result", data: { session: structuredClone(nextSession), result } });
      onEvent({ event: "done", data: { ok: true } });
    },

    async getHistory(payload: AgentHistoryPayload) {
      if (payload.sessionId) {
        const session = readSession(payload);
        return session ? structuredClone(session) : null;
      }
      const { userId, sceneId } = principal(payload);
      return [...sessions.values()]
        .filter((session) => session.userId === userId && session.sceneId === sceneId)
        .reverse()
        .slice(0, payload.limit ?? 20)
        .map((session) => ({
          ...structuredClone(session),
          title: `Mock · ${session.workingInput || "对话"}`,
        }));
    },

    async confirm(payload: AgentHistoryPayload & { sessionId: string }) {
      const session = readSession(payload);
      if (!session?.latestResult?.canCreate) throw new Error("没有可确认的 Mock 结果，请先补齐参数。");
      const existing = confirmations.get(session.sessionId);
      const id = existing?.input === session.workingInput ? existing.id : `mock_crowd_${crypto.randomUUID()}`;
      confirmations.set(session.sessionId, { input: session.workingInput, id });
      return { ok: true, id };
    },
  };
}

export const mockAgentApi = createMockAgentApi();
