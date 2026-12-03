import type { AgentSessionState, AgentTraceNode, AgentTurnMode, AgentWorkflowTrace, ChatMessage, MainAgentResult, PatchCommand } from "../src/agent";
import { classifyCrowdIntent, runCrowdAgentGraph } from "./langgraphCrowdWorkflow";
import { chatWithLLM } from "./llmClient";
import { formatMemoryContext, recallMemories } from "./memoryStore";

export interface AgentRuntimeEvent {
  event: "session" | "state" | "component" | "token" | "trace" | "message" | "result" | "error" | "done";
  data: unknown;
}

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

function buildAssistantReply(result: Awaited<ReturnType<typeof runCrowdAgentGraph>>) {
  if (result.missingSlots.length > 0) {
    return `${result.answer}\n需要补充：${result.missingSlots.join("、")}。`;
  }
  if (result.intent === "tag_crowd") {
    return `${result.answer}\n我已经返显逻辑树和标签条件，确认后可以创建人群。`;
  }
  return result.answer;
}

function buildChatResult(input: string, answer: string, usedModel: boolean): MainAgentResult {
  const trace = {
    agent: "ChatAgent" as const,
    node: "非圈人需求闲聊回复",
    status: usedModel ? ("success" as const) : ("warning" as const),
    detail: usedModel ? "用户输入不是创建人群需求，已直接调用大模型回复。" : "未配置可用大模型，返回本地兜底回复。",
  };

  return {
    handledBy: "unknown",
    answer,
    dsl: [],
    conditions: [],
    condition: [],
    protocol: [],
    missingSlots: [],
    ui: [{ componentType: "resultCard", payload: { title: "闲聊回复", input, answer } }],
    trace: [trace],
    intent: "unknown",
    intentLabel: "闲聊回复",
    needConfirm: false,
    canCreate: false,
    warnings: [],
    structuredOutput: {
      intent: "unknown",
      route: "闲聊回复",
      needConfirm: false,
      dsl: [],
      condition: [],
      protocol: [],
      missingSlots: [],
    },
  };
}

function mockDelay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeTraceId() {
  return `trace_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function makeTraceNode(
  nodeId: AgentTraceNode["nodeId"],
  nodeType: AgentTraceNode["nodeType"],
  label: string,
  input: string,
  output: Record<string, unknown>,
  dependsOn: string[] = [],
  status: AgentTraceNode["status"] = "completed",
): AgentTraceNode {
  return { nodeId, nodeType, label, input, output, status, dependsOn };
}

function hasCreateIntent(input: string) {
  return /圈选|圈一批|创建|新建|找一批|筛选|人群|用户/.test(input);
}

function hasModifyIntent(input: string) {
  return /改成|变成|换成|替换|修改|调整|改为|换为|不是.+是/.test(input);
}

function makeCommandId() {
  return `cmd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function extractPatchCommand(input: string, result: MainAgentResult | null, traceId?: string): PatchCommand | null {
  if (!result || !hasModifyIntent(input)) return null;
  const targetBrand =
    input.match(/(?:改成|变成|换成|替换为|修改为|调整为|改为|换为)(小米|华为|苹果|iphone)/i)?.[1] ??
    [...input.matchAll(/小米|华为|苹果|iphone/gi)].map((match) => match[0]).at(-1);
  if (!targetBrand) return null;

  const brandCondition = result.conditions.find((condition) => {
    const currentBrand = condition.params.brand;
    if (typeof currentBrand !== "string" || currentBrand === targetBrand) return false;
    return input.includes(currentBrand) || /品牌|手机|商品/.test(input);
  });

  if (!brandCondition) return null;
  return {
    commandId: makeCommandId(),
    traceId: traceId ?? "",
    op: "replace",
    path: `/conditions/${brandCondition.nodeId}/params/brand`,
    from: String(brandCondition.params.brand),
    value: targetBrand,
    targetNodeId: brandCondition.nodeId,
    targetField: "params.brand",
    reason: `用户要求将品牌从${String(brandCondition.params.brand)}修改为${targetBrand}`,
  };
}

function classifyTurn(state: AgentSessionState, input: string): { mode: AgentTurnMode; traceId: string; patchCommand?: PatchCommand } {
  if (state.activeTraceId) {
    const patchCommand = extractPatchCommand(input, state.latestResult, state.activeTraceId);
    if (patchCommand) return { mode: "modify", traceId: state.activeTraceId, patchCommand };
  }
  return { mode: "create", traceId: makeTraceId() };
}

function replaceBrandText(text: string, brand: string) {
  return text.replace(/小米|华为|苹果|iphone/gi, brand);
}

function applyPatchCommandToResult(result: MainAgentResult, command: PatchCommand): MainAgentResult {
  const next = JSON.parse(JSON.stringify(result)) as MainAgentResult;
  const brand = String(command.value ?? "");
  const nodeId = command.targetNodeId;

  next.conditions = next.conditions.map((condition) =>
    command.op === "replace" && command.targetField === "params.brand" && condition.nodeId === nodeId
      ? {
          ...condition,
          sourceText: replaceBrandText(condition.sourceText, brand),
          params: { ...condition.params, brand },
        }
      : condition,
  );
  next.dsl = next.dsl.map((node) =>
    command.op === "replace" && command.targetField === "params.brand" && node.type === "tag" && node.id === nodeId
      ? { ...node, context: replaceBrandText(node.context, brand) }
      : node,
  );
  next.protocol = next.protocol.map((node) =>
    command.op === "replace" && command.targetField === "params.brand" && node.type === 2 && node.id === nodeId
      ? { ...node, params: { ...node.params, brand } }
      : node,
  );
  next.condition = next.condition.map((condition) =>
    command.op === "replace" && command.targetField === "params.brand" && condition.type === "tag" && condition.brandName
      ? { ...condition, brandName: brand }
      : condition,
  );
  next.structuredOutput = {
    ...next.structuredOutput,
    dsl: next.dsl,
    condition: next.condition,
    protocol: next.structuredOutput.protocol.map((node) =>
      command.op === "replace" && command.targetField === "params.brand" && node.type === 2 && node.id === nodeId
        ? { ...node, params: { ...node.params, brand } }
        : node,
    ),
  };
  next.trace = [
    ...next.trace,
    {
      agent: "TagCrowdAgent",
      node: "PatchCommand 局部重放",
      status: "success",
      detail: `traceId=${command.traceId}，执行 ${command.commandId}：${command.path} ${String(command.from)} → ${String(command.value)}，仅重放受影响 DAG 节点之后的链路。`,
    },
  ];
  return next;
}

function upsertTrace(state: AgentSessionState, trace: AgentWorkflowTrace) {
  const traces = state.traces ?? [];
  return [...traces.filter((item) => item.traceId !== trace.traceId), trace];
}

function createTraceRecord(traceId: string, input: string, result: MainAgentResult): AgentWorkflowTrace {
  const now = Date.now();
  const nodes: AgentTraceNode[] = [
    makeTraceNode("llmNormalize", "llmNormalize", "语义归一化", input, { normalizedInput: input }),
    makeTraceNode("routeIntent", "routeIntent", "意图识别与条件路由", input, { intent: result.intent, route: result.intentLabel }, ["llmNormalize"]),
    makeTraceNode(
      "subAgent",
      "subAgent",
      result.intentLabel,
      input,
      {
        conditions: result.conditions.map((condition) => ({ nodeId: condition.nodeId, params: condition.params })),
      },
      ["routeIntent"],
    ),
    makeTraceNode(
      "finalize",
      "finalize",
      "协议输出",
      input,
      {
        protocolNodes: result.protocol.length,
        canCreate: result.canCreate,
      },
      ["subAgent"],
    ),
  ];

  return {
    traceId,
    mode: "create",
    originalInput: input,
    currentInput: input,
    createdAt: now,
    updatedAt: now,
    nodes,
    edges: [
      { from: "llmNormalize", to: "routeIntent", reason: "归一化结果决定路由输入" },
      { from: "routeIntent", to: "subAgent", reason: "路由结果决定子 Agent" },
      { from: "subAgent", to: "finalize", reason: "子 Agent 输出决定最终协议" },
    ],
    patchCommands: [],
  };
}

function patchTraceRecord(
  trace: AgentWorkflowTrace | undefined,
  input: string,
  command: PatchCommand,
): AgentWorkflowTrace {
  const now = Date.now();
  const base = trace ?? {
    traceId: makeTraceId(),
    mode: "modify" as const,
    originalInput: input,
    currentInput: input,
    createdAt: now,
    updatedAt: now,
    nodes: [],
    edges: [],
    patchCommands: [],
  };
  const affectedNodeId = "subAgent";
  const downstream = new Set([affectedNodeId, ...base.edges.filter((edge) => edge.from === affectedNodeId).map((edge) => edge.to)]);

  return {
    ...base,
    mode: "modify",
    currentInput: command.targetField === "params.brand" ? replaceBrandText(base.currentInput, String(command.value ?? "")) : base.currentInput,
    updatedAt: now,
    nodes: base.nodes.map((node) => {
      if (node.nodeId === affectedNodeId) {
        return {
          ...node,
          status: "patched",
          invalidatedBy: command.commandId,
          patchCommands: [...(node.patchCommands ?? []), command],
          output: {
            ...node.output,
            patchedNodeId: command.targetNodeId,
            patchPath: command.path,
            from: command.from,
            value: command.value,
          },
        };
      }
      if (downstream.has(node.nodeId) && node.nodeId !== affectedNodeId) {
        return {
          ...node,
          status: "completed",
          input: command.targetField === "params.brand" ? replaceBrandText(node.input, String(command.value ?? "")) : node.input,
          invalidatedBy: command.commandId,
          output: {
            ...node.output,
            replayedFrom: affectedNodeId,
            patchCommandId: command.commandId,
          },
        };
      }
      return node;
    }),
    patchCommands: [...(base.patchCommands ?? []), command],
  };
}

export async function runAgentTurn(
  state: AgentSessionState,
  input: string,
  emit: (event: AgentRuntimeEvent) => void,
): Promise<AgentSessionState> {
  const trimmed = input.trim();
  if (!trimmed) return state;

  emit({ event: "session", data: { sessionId: state.sessionId } });
  const turn = classifyTurn(state, trimmed);

  if (turn.mode !== "modify" && classifyCrowdIntent(trimmed) === "unknown") {
    const traceId = turn.traceId;
    const chat = await chatWithLLM(trimmed, state.workingInput);
    const result = buildChatResult(trimmed, chat.answer, chat.usedModel);
    const traceRecord: AgentWorkflowTrace = {
      traceId,
      mode: "create",
      originalInput: trimmed,
      currentInput: trimmed,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      nodes: [
        makeTraceNode("routeIntent", "routeIntent", "识别为非圈人需求", trimmed, { intent: "unknown", route: "ChatAgent" }, []),
        makeTraceNode("subAgent", "subAgent", "ChatAgent", trimmed, { usedModel: chat.usedModel }, ["routeIntent"]),
        makeTraceNode("finalize", "finalize", "自然语言回复", trimmed, { canCreate: false }, ["subAgent"]),
      ],
      edges: [
        { from: "routeIntent", to: "subAgent", reason: "非创建人群需求直接转 ChatAgent" },
        { from: "subAgent", to: "finalize", reason: "大模型回复完成" },
      ],
      patchCommands: [],
    };
    const nextState: AgentSessionState = {
      ...state,
      messages: [
        ...state.messages,
        { ...makeMessage("user", trimmed), traceId },
        { ...makeMessage("assistant", chat.answer, result), traceId },
      ],
      workingInput: state.workingInput,
      pendingSlots: [],
      latestResult: result,
      activeTraceId: traceId,
      traces: upsertTrace(state, traceRecord),
    };

    emit({ event: "message", data: { role: "assistant", content: chat.answer } });
    emit({ event: "result", data: { session: nextState, result } });
    emit({ event: "done", data: { ok: true } });
    return nextState;
  }

  emit({
    event: "state",
    data: {
      status: "submitted",
      label: "请求已提交",
      description: "用户输入已进入 Agent Runtime，准备创建本轮消息和执行计划。",
    },
  });
  emit({
    event: "component",
    data: {
      id: "request",
      type: "queue",
      label: "请求队列",
      status: "pending",
      items: [
        { title: "接收用户输入", status: "completed" },
        { title: "等待 Agent Runtime 分配执行节点", status: "pending" },
        { title: "生成结构化圈人协议", status: "pending" },
      ],
    },
  });
  await mockDelay(260);
  emit({ event: "trace", data: { agent: "ServerRuntime", node: "SSE 连接建立", status: "success", detail: "开始处理用户消息" } });

  emit({
    event: "component",
    data: {
      id: "turn-classifier",
      type: "tool",
      label: "TurnClassifier",
      status: "output-available",
      input: { message: trimmed, previousTraceId: state.activeTraceId ?? "无" },
      output: {
        mode: turn.mode,
        traceId: turn.traceId,
        reason:
          turn.mode === "modify"
            ? "检测到修改语义，且上一轮结果中存在可定位的品牌参数节点。"
            : "未命中可定位修改，按新的创建人群流程执行。",
      },
    },
  });

  if (turn.mode === "modify" && turn.patchCommand && state.latestResult) {
    const patchedResult = applyPatchCommandToResult(state.latestResult, turn.patchCommand);
    const previousTrace = (state.traces ?? []).find((trace) => trace.traceId === turn.traceId);
    const patchedTrace = patchTraceRecord(previousTrace, trimmed, turn.patchCommand);
    const reply = `已基于上次 traceId=${turn.traceId} 生成 PatchCommand：${turn.patchCommand.op} ${turn.patchCommand.path}。\n已将${String(turn.patchCommand.from)}改为${String(turn.patchCommand.value)}，没有重新执行完整 Agent，只重放 DAG 中受影响节点后的协议输出链路。`;
    const nextState: AgentSessionState = {
      ...state,
      messages: [
        ...state.messages,
        makeMessage("user", trimmed, undefined),
        makeMessage("assistant", reply, patchedResult),
      ].map((message, index, messages) => (index >= messages.length - 2 ? { ...message, traceId: turn.traceId } : message)),
      workingInput: turn.patchCommand.targetField === "params.brand" ? replaceBrandText(state.workingInput, String(turn.patchCommand.value ?? "")) : state.workingInput,
      pendingSlots: patchedResult.missingSlots,
      latestResult: patchedResult,
      activeTraceId: turn.traceId,
      traces: upsertTrace(state, patchedTrace),
    };

    emit({
      event: "state",
      data: {
        status: "running",
        label: "修改上次人群",
        description: `复用 traceId=${turn.traceId}，从 PatchCommand 命中的 ${turn.patchCommand.targetNodeId} 对应 DAG 节点之后继续执行。`,
      },
    });
    emit({
      event: "component",
      data: {
        id: "plan",
        type: "plan",
        label: "局部重放计划",
        status: "output-available",
        steps: [
          { title: "读取上次 checkpoint DAG", status: "completed" },
          { title: `生成 PatchCommand：${turn.patchCommand.commandId}`, status: "completed" },
          { title: `定位 path：${turn.patchCommand.path}`, status: "completed" },
          { title: "标记 subAgent 下游节点失效并重放 finalize/result", status: "completed" },
        ],
      },
    });
    emit({
      event: "component",
      data: {
        id: "result",
        type: "result",
        label: "局部修改结果",
        status: "output-available",
        output: {
          mode: "modify",
          traceId: turn.traceId,
          patchCommand: turn.patchCommand,
          dag: {
            nodes: patchedTrace.nodes.map((node) => ({ nodeId: node.nodeId, status: node.status, invalidatedBy: node.invalidatedBy })),
            edges: patchedTrace.edges,
          },
          protocolNodes: patchedResult.protocol.length,
          canCreate: patchedResult.canCreate,
        },
      },
    });
    emit({
      event: "state",
      data: {
        status: "output-available",
        label: "局部修改完成",
        description: "已复用上次 traceId 并完成后续协议输出。",
      },
    });
    emit({ event: "message", data: { role: "assistant", content: reply } });
    emit({ event: "result", data: { session: nextState, result: patchedResult } });
    emit({ event: "done", data: { ok: true } });
    return nextState;
  }

  const finalInput = mergeInput(state, trimmed);
  const memories = await recallMemories(state.userId, state.sceneId, finalInput);
  const memoryContext = formatMemoryContext(memories);
  const graphContext = [state.workingInput, memoryContext].filter(Boolean).join("\n");
  emit({
    event: "state",
    data: {
      status: "pending",
      label: "新建 trace 并等待推理节点",
      description: shouldMergeWithPrevious(state, trimmed) ? "检测到上一轮缺失槽位，本轮输入将作为补充条件合并。" : "本轮输入将作为新的圈人需求处理。",
    },
  });
  if (memoryContext) {
    emit({
      event: "component",
      data: {
        id: "long-term-memory",
        type: "tool",
        label: "PostgresMemory",
        status: "output-available",
        input: { userId: state.userId, sceneId: state.sceneId, query: finalInput },
        output: { recalled: memories.length, memories: memories.map((memory) => memory.content) },
      },
    });
  }
  emit({
    event: "component",
    data: {
      id: "plan",
      type: "plan",
      label: "执行计划",
      status: "active",
      steps: [
        { title: "语义归一化", status: "active" },
        { title: "意图识别与条件路由", status: "pending" },
        { title: "子 Agent 解析", status: "pending" },
        { title: "输出协议和确认组件", status: "pending" },
      ],
    },
  });
  await mockDelay(360);
  const result = await runCrowdAgentGraph(
    {
      input: finalInput,
      context: graphContext,
      userId: state.userId,
      sceneId: state.sceneId,
    },
    emit,
  );
  const reply = buildAssistantReply(result);
  const traceRecord = createTraceRecord(turn.traceId, finalInput, result);
  const nextState: AgentSessionState = {
    ...state,
    messages: [
      ...state.messages,
      { ...makeMessage("user", trimmed), traceId: turn.traceId },
      { ...makeMessage("assistant", reply, result), traceId: turn.traceId },
    ],
    workingInput: finalInput,
    pendingSlots: result.missingSlots,
    latestResult: result,
    activeTraceId: turn.traceId,
    traces: upsertTrace(state, traceRecord),
  };
  emit({ event: "message", data: { role: "assistant", content: reply } });
  emit({
    event: "component",
    data: {
      id: "result",
      type: "result",
      label: result.intent === "unknown" ? "闲聊回复" : "最终圈人协议",
      status: result.canCreate || result.intent === "unknown" ? "output-available" : "needs-input",
      output: {
        mode: "create",
        traceId: turn.traceId,
        intentLabel: result.intentLabel,
        conditionsCount: result.conditions.length,
        ...(result.intent === "tag_crowd" ? { condition: result.condition } : {}),
        protocolNodes: result.protocol.length,
        missingSlots: result.missingSlots,
        canCreate: result.canCreate,
      },
    },
  });
  emit({
    event: "state",
    data: {
      status: result.canCreate || result.intent === "unknown" ? "output-available" : "needs-input",
      label: result.intent === "unknown" ? "已回复" : result.canCreate ? "协议已生成" : "等待补充信息",
      description:
        result.intent === "unknown"
          ? "当前输入不是创建人群需求，已由大模型完成闲聊回复。"
          : result.canCreate
            ? "结构化协议已可用于创建人群。"
            : `仍缺少：${result.missingSlots.join("、") || "有效圈人条件"}。`,
    },
  });
  emit({ event: "result", data: { session: nextState, result } });
  emit({ event: "done", data: { ok: true } });

  return nextState;
}
