import React, { useEffect, useMemo, useRef, useState } from "react";
import { Bubble, Conversations, Prompts, Sender, XProvider, type BubbleItemType, type PromptsItemType } from "@ant-design/x";
import { Badge, Button, ConfigProvider, Progress, Space, Tag, Tooltip } from "antd";
import {
  ApartmentOutlined,
  ApiOutlined,
  CheckCircleOutlined,
  DatabaseOutlined,
  FieldTimeOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  RobotOutlined,
  SendOutlined,
  UserOutlined,
  WifiOutlined,
} from "@ant-design/icons";
import {
  confirmCrowdMemory,
  createAgentSession,
  crowdAgentSamples,
  getHistory,
  isMockAgentMode,
  sendAgentMessageSSE,
  type AgentRuntimeComponent,
  type AgentRuntimeStatus,
  type AgentStatePayload,
  type AgentSessionState,
  type MainAgentResult,
  type ParsedTagCondition,
  type ProtocolNode,
} from "../agent";
import "./AgentMain.css";

function formatParams(params: ParsedTagCondition["params"]) {
  const entries = Object.entries(params);
  if (entries.length === 0) return "待补充";
  return entries.map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join("/") : value}`).join("；");
}

function countProtocolTags(protocol: ProtocolNode[]) {
  return protocol.filter((node) => node.type === 2).length;
}

const brandOptions = ["小米", "华为", "苹果"];

const requestQueueComponent: AgentRuntimeComponent = {
  id: "request",
  type: "queue",
  label: "请求队列",
  status: "output-available",
  items: [
    { title: "接收用户输入", status: "completed" },
    { title: "等待 Agent Runtime 分配执行节点", status: "completed" },
    { title: "生成结构化圈人协议", status: "completed" },
  ],
};

function isLikelyCrowdRequest(input: string) {
  return /圈选|圈一批|创建人群|新建人群|找一批|筛选|人群|浏览|购买|加购|偏好|活跃|城市|品类|手机|模型|算法|预测|用户/.test(input);
}

function replaceBrandText(text: string, brand: string) {
  return text.replace(/小米|华为|苹果|iphone/gi, brand);
}

function patchResultBrand(result: MainAgentResult, nodeId: string, brand: string): MainAgentResult {
  const next = JSON.parse(JSON.stringify(result)) as MainAgentResult;

  next.conditions = next.conditions.map((condition) => {
    if (condition.nodeId !== nodeId) return condition;
    return {
      ...condition,
      sourceText: replaceBrandText(condition.sourceText, brand),
      params: {
        ...condition.params,
        brand,
      },
    };
  });

  next.dsl = next.dsl.map((node) => {
    if (node.type !== "tag" || node.id !== nodeId) return node;
    return {
      ...node,
      context: replaceBrandText(node.context, brand),
    };
  });

  next.protocol = next.protocol.map((node) => {
    if (node.type !== 2 || node.id !== nodeId) return node;
    return {
      ...node,
      params: {
        ...node.params,
        brand,
      },
    };
  });

  next.condition = next.condition.map((condition) =>
    condition.type === "tag" && condition.brandName ? { ...condition, brandName: brand } : condition,
  );

  next.structuredOutput = {
    ...next.structuredOutput,
    dsl: next.dsl,
    condition: next.condition,
    protocol: next.structuredOutput.protocol.map((node) => {
      if (node.type !== 2 || node.id !== nodeId) return node;
      return {
        ...node,
        params: {
          ...node.params,
          brand,
        },
      };
    }),
  };

  next.trace = [
    ...next.trace,
    {
      agent: "TagCrowdAgent",
      node: "局部协议补丁",
      status: "success",
      detail: `已定位 nodeId=${nodeId} 的行为标签，仅将品牌参数改为${brand}，未重新执行 Agent。`,
    },
  ];

  return next;
}

function statusColor(status: MainAgentResult["trace"][number]["status"]) {
  if (status === "success") return "success";
  if (status === "warning") return "warning";
  return "default";
}

const runtimeStatusMeta: Record<AgentRuntimeStatus, { label: string; color: string }> = {
  submitted: { label: "Submitted", color: "blue" },
  pending: { label: "Pending", color: "gold" },
  "input-streaming": { label: "Input streaming", color: "purple" },
  "input-available": { label: "Input available", color: "cyan" },
  running: { label: "Running", color: "processing" },
  "output-available": { label: "Completed", color: "success" },
  "needs-input": { label: "Needs input", color: "warning" },
  "output-error": { label: "Failed", color: "error" },
  done: { label: "Done", color: "success" },
};

function componentStatusColor(status: AgentRuntimeComponent["status"]) {
  if (status === "pending") return "default";
  if (status === "active" || status === "running" || status === "input-streaming") return "processing";
  if (status === "needs-input") return "warning";
  if (status === "output-error") return "error";
  if (status === "output-available" || status === "completed" || status === "done") return "success";
  return "blue";
}

function readableComponentType(type: AgentRuntimeComponent["type"]) {
  return {
    reasoning: "Reasoning",
    tool: "Tool",
    plan: "Plan",
    queue: "Queue",
    result: "Result",
  }[type];
}

function logicOperatorLabel(value: string, negative?: boolean) {
  const normalized = value.toLowerCase();
  if (negative) return normalized === "or" ? "并差" : "交差";
  if (normalized === "or") return "并";
  if (normalized === "not") return "差";
  return "交";
}

function formatConditionTagDescription(condition: MainAgentResult["condition"][number]) {
  if (condition.type !== "tag") return "";
  const parts = [
    condition.time ? `近${condition.time}天` : "",
    condition.labelName,
    condition.brandName,
    condition.cateName,
  ].filter(Boolean);
  return parts.length > 0 ? `${parts.join(" · ")}的人` : "暂无描述信息";
}

function ResultLogicPreview({ result }: { result: MainAgentResult }) {
  const conditionNodes = result.condition;
  const logicItems: Array<{
    key: string;
    title: string;
    description: string;
    operator?: string;
  }> = [];
  let pendingOperator: string | undefined;

  if (conditionNodes.filter((node) => node.type === "tag").length === 0) {
    return <div className="agent-empty">当前没有可展示的标签逻辑。</div>;
  }

  conditionNodes.forEach((node, index) => {
    if (node.type === "operator") {
      pendingOperator = node.value;
      return;
    }
    const title = node.labelName || `标签 ${logicItems.length + 1}`;
    logicItems.push({
      key: `${node.type}-${index}-${title}`,
      title,
      description: formatConditionTagDescription(node),
      operator: logicItems.length > 0 ? pendingOperator ?? "AND" : undefined,
    });
    pendingOperator = undefined;
  });

  return (
    <div className="agent-logic-preview">
      <div className="agent-logic-group-label">条件组 1</div>
      <div className="agent-logic-flow">
        {logicItems.map((item) => (
          <div className="agent-logic-row" key={item.key}>
            <div className="agent-logic-rail">
              {item.operator && <span>{logicOperatorLabel(item.operator)}</span>}
            </div>
            <div className="agent-logic-card">
              <strong>{item.title}</strong>
              <p>{item.description}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function ResultConfirmPanel({
  result,
  onConfirmCreateCrowd,
  canShowConfirm,
  isConfirming,
  confirmed,
  confirmError,
}: {
  result: MainAgentResult;
  onConfirmCreateCrowd?: () => void;
  canShowConfirm?: boolean;
  isConfirming?: boolean;
  confirmed?: boolean;
  confirmError?: string;
}) {
  if (!canShowConfirm || !result.canCreate) return null;

  return (
    <div className="agent-confirm-panel">
      <div>
        <strong>结果确认</strong>
        <p>{isMockAgentMode
          ? confirmed ? "Mock 确认完成，未创建真实人群或写入长期记忆。" : "可以模拟确认；本操作不会执行 SQL 或创建真实人群。"
          : confirmed ? "人群协议已提交，并写入长期记忆。" : "校验信息已通过，可以确认创建人群。"}</p>
        {confirmError && <span>{isMockAgentMode ? "Mock 确认失败" : "长期记忆写入失败"}：{confirmError}</span>}
      </div>
      <Button
        disabled={confirmed || isConfirming}
        icon={<CheckCircleOutlined />}
        loading={isConfirming}
        onClick={onConfirmCreateCrowd}
        type="primary"
      >
        {isMockAgentMode ? confirmed ? "已模拟确认" : "模拟创建人群" : confirmed ? "已创建" : "确认创建人群"}
      </Button>
    </div>
  );
}

function RuntimeResultPreview({
  result,
  onConfirmCreateCrowd,
  isConfirming,
  confirmed,
  confirmError,
}: {
  result: MainAgentResult;
  onConfirmCreateCrowd?: () => void;
  isConfirming?: boolean;
  confirmed?: boolean;
  confirmError?: string;
}) {
  if (result.intent !== "tag_crowd" && (!isMockAgentMode || result.intent === "unknown")) return null;

  return (
    <div className="agent-runtime-result-preview">
      {result.intent === "tag_crowd" ? <ResultLogicPreview result={result} /> : <p>{result.answer}</p>}
      <ResultConfirmPanel
        canShowConfirm
        confirmed={confirmed}
        confirmError={confirmError}
        isConfirming={isConfirming}
        onConfirmCreateCrowd={onConfirmCreateCrowd}
        result={result}
      />
    </div>
  );
}

function RuntimeCodeBox({ data }: { data: unknown }) {
  return (
    <pre className="agent-runtime-code">
      {JSON.stringify(data, null, 2)}
    </pre>
  );
}

function RuntimeStepList({ steps }: { steps?: AgentRuntimeComponent["steps"] }) {
  if (!steps?.length) return null;

  return (
    <div className="agent-runtime-steps">
      {steps.map((step, index) => (
        <div className={`agent-runtime-step ${step.status}`} key={`${step.title}-${index}`}>
          <span />
          <div>
            <strong>{step.title}</strong>
            {step.description && <p>{step.description}</p>}
          </div>
        </div>
      ))}
    </div>
  );
}

function RuntimeComponentCard({
  component,
  result,
  onConfirmCreateCrowd,
  isConfirming,
  confirmed,
  confirmError,
  showFinalResultPreview,
}: {
  component: AgentRuntimeComponent;
  result?: MainAgentResult | null;
  onConfirmCreateCrowd?: () => void;
  isConfirming?: boolean;
  confirmed?: boolean;
  confirmError?: string;
  showFinalResultPreview?: boolean;
}) {
  const isFinalResultComponent = showFinalResultPreview && component.type === "result" && component.id === "result" && result;

  return (
    <section className={`agent-runtime-card ${component.type}`}>
      <header>
        <div>
          <span>{readableComponentType(component.type)}</span>
          <strong>{component.label}</strong>
        </div>
        <Tag color={componentStatusColor(component.status)}>{component.status}</Tag>
      </header>
      {component.description && <p className="agent-runtime-description">{component.description}</p>}
      {component.items && (
        <div className="agent-runtime-queue">
          {component.items.map((item) => (
            <div key={item.title}>
              <Badge status={item.status === "pending" ? "default" : "success"} />
              <span>{item.title}</span>
              <Tag color={componentStatusColor(item.status)}>{item.status}</Tag>
            </div>
          ))}
        </div>
      )}
      <RuntimeStepList steps={component.steps} />
      {component.input && (
        <div className="agent-runtime-io">
          <span>Input</span>
          <RuntimeCodeBox data={component.input} />
        </div>
      )}
      {isFinalResultComponent && (
        <RuntimeResultPreview
          confirmed={confirmed}
          confirmError={confirmError}
          isConfirming={isConfirming}
          onConfirmCreateCrowd={onConfirmCreateCrowd}
          result={result}
        />
      )}
      {component.output && (
        <div className="agent-runtime-io">
          <span>Output</span>
          <RuntimeCodeBox data={component.output} />
        </div>
      )}
    </section>
  );
}

interface RuntimeEventLog {
  id: string;
  at: number;
  kind: "state" | "component" | "token" | "result" | "done" | "error";
  title: string;
  detail: string;
  status?: string;
}

interface HistorySessionItem {
  sessionId: string;
  title: string;
  latestMessage: string;
  workingInput: string;
  latestResult: MainAgentResult | null;
  createdAt: string;
  updatedAt: string;
}

function normalizeAgentSession(data: unknown, fallback: AgentSessionState): AgentSessionState {
  const source = (data ?? {}) as Partial<AgentSessionState>;
  return {
    sessionId: typeof source.sessionId === "string" ? source.sessionId : fallback.sessionId,
    userId: typeof source.userId === "string" ? source.userId : fallback.userId,
    sceneId: typeof source.sceneId === "string" ? source.sceneId : fallback.sceneId,
    messages: Array.isArray(source.messages) ? source.messages : [],
    workingInput: typeof source.workingInput === "string" ? source.workingInput : "",
    pendingSlots: Array.isArray(source.pendingSlots) ? source.pendingSlots : [],
    latestResult: source.latestResult ?? null,
    activeTraceId: source.activeTraceId,
    traces: Array.isArray(source.traces) ? source.traces : [],
  };
}

function RuntimePanel({
  state,
  components,
  streamPreview,
  events,
  isReplaying,
  onReplay,
  result,
  onConfirmCreateCrowd,
  isConfirming,
  confirmed,
  confirmError,
}: {
  state: AgentStatePayload | null;
  components: AgentRuntimeComponent[];
  streamPreview: string;
  events: RuntimeEventLog[];
  isReplaying: boolean;
  onReplay: () => void;
  result?: MainAgentResult | null;
  onConfirmCreateCrowd?: () => void;
  isConfirming?: boolean;
  confirmed?: boolean;
  confirmError?: string;
}) {
  const status = state?.status ?? "pending";
  const meta = runtimeStatusMeta[status];
  const showFinalResultPreview = status === "done";

  return (
    <div className="agent-runtime-panel">
      <div className="agent-runtime-head">
        <span className={`agent-runtime-dot ${status}`} />
        <div>
          <strong>{state?.label ?? "等待服务端状态"}</strong>
          <p>{state?.description ?? "请求已发送，等待 mock SSE 返回 pending 之后的状态变更。"}</p>
        </div>
        <Tag color={meta.color}>{meta.label}</Tag>
      </div>
      <section className="agent-runtime-timeline">
        <header>
          <div>
            <strong>状态流转时间线</strong>
            <span>{events.length} events</span>
          </div>
          <Button disabled={events.length === 0 || isReplaying} icon={<PlayCircleOutlined />} onClick={onReplay} size="small">
            重播状态流
          </Button>
        </header>
        {events.length > 0 ? (
          <div className="agent-runtime-event-list">
            {events.map((event) => (
              <div className={`agent-runtime-event ${event.kind}`} key={event.id}>
                <span>{new Date(event.at).toLocaleTimeString()}</span>
                <div>
                  <strong>{event.title}</strong>
                  <p>{event.detail}</p>
                </div>
                {event.status && (
                  <Tag
                    color={
                      event.status === "output-error"
                        ? "error"
                        : event.status === "needs-input"
                          ? "warning"
                          : event.status === "done"
                            ? "success"
                            : "processing"
                    }
                  >
                    {event.status}
                  </Tag>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="agent-runtime-description">等待第一条 SSE 状态事件。</p>
        )}
      </section>
      {streamPreview && (
        <section className="agent-runtime-card reasoning">
          <header>
            <div>
              <span>{isMockAgentMode ? "Mock" : "Reasoning"}</span>
              <strong>{isMockAgentMode ? "Mock Response Stream" : "LLM Token Stream"}</strong>
            </div>
            <Tag color="processing">streaming</Tag>
          </header>
          <p className="agent-runtime-description">{streamPreview}</p>
        </section>
      )}
      {components.length > 0 && (
        <div className="agent-runtime-components">
          {components.map((component) => (
            <RuntimeComponentCard
              component={component}
              confirmed={confirmed}
              confirmError={confirmError}
              isConfirming={isConfirming}
              key={component.id}
              onConfirmCreateCrowd={onConfirmCreateCrowd}
              result={result}
              showFinalResultPreview={showFinalResultPreview}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function ResultInspector({
  result,
  onPatchBrand,
}: {
  result: MainAgentResult;
  onPatchBrand?: (nodeId: string, brand: string) => void;
}) {
  return (
    <div className="agent-response">
      <div className="agent-metric-strip">
        <div>
          <span>路由</span>
          <strong>{result.intentLabel}</strong>
        </div>
        <div>
          <span>协议节点</span>
          <strong>{result.protocol.length}</strong>
        </div>
        <div>
          <span>标签节点</span>
          <strong>{countProtocolTags(result.protocol)}</strong>
        </div>
        <div>
          <span>缺失槽位</span>
          <strong>{result.missingSlots.length || "无"}</strong>
        </div>
      </div>

      <div className="agent-card">
        <div className="agent-card-title">
          <FieldTimeOutlined />
          <span>全链路执行轨迹</span>
        </div>
        <div className="agent-trace">
          {result.trace.map((step) => (
            <div className="agent-trace-row" key={`${step.agent}-${step.node}`}>
              <Tag color={statusColor(step.status)}>{step.status}</Tag>
              <div>
                <strong>
                  {step.agent} / {step.node}
                </strong>
                <p>{step.detail}</p>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="agent-card">
        <div className="agent-card-title">
          <ApartmentOutlined />
          <span>子 Agent 命中</span>
        </div>
        <div className="agent-route-grid">
          {[
            ["tag_crowd", "标签圈人"],
            ["model_crowd", "算法模型"],
            ["preset_skill", "固定组合"],
          ].map(([intent, label]) => (
            <div className={`agent-route-item ${result.intent === intent ? "active" : ""}`} key={intent}>
              <span>{label}</span>
              <strong>{result.intent === intent ? "当前路由" : "未命中"}</strong>
            </div>
          ))}
        </div>
      </div>

      <div className="agent-card">
        <div className="agent-card-title">
          <DatabaseOutlined />
          <span>原子标签解析</span>
        </div>
        {result.conditions.length > 0 ? (
          <div className="agent-rule-table">
            {result.conditions.map((condition) => (
              <div className="agent-rule-row" key={condition.nodeId}>
                <div>
                  <strong>{condition.label}</strong>
                  <p>
                    {condition.tagCode} · {condition.sourceText}
                  </p>
                </div>
                <Tag color={condition.fromKnowledgeBase ? "gold" : "green"}>
                  {condition.fromKnowledgeBase ? "知识库兜底" : "标签集命中"}
                </Tag>
                <div className="agent-param-cell">
                  <code>{formatParams(condition.params)}</code>
                  {typeof condition.params.brand === "string" && (
                    <div className="agent-brand-patch">
                      {brandOptions.map((brand) => (
                        <button
                          className={condition.params.brand === brand ? "active" : ""}
                          disabled={condition.params.brand === brand}
                          key={brand}
                          onClick={() => onPatchBrand?.(condition.nodeId, brand)}
                          type="button"
                        >
                          {brand}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <Progress percent={Math.round(condition.confidence * 100)} size="small" showInfo={false} />
              </div>
            ))}
          </div>
        ) : (
          <div className="agent-empty">当前没有进入标签圈人解析，或没有生成合法标签条件。</div>
        )}
      </div>

      <details className="agent-json-details">
        <summary>查看结构化输出 JSON</summary>
        <div className="agent-json">
          <pre>{JSON.stringify(result.structuredOutput, null, 2)}</pre>
        </div>
      </details>
    </div>
  );
}

function MessageContent({
  content,
  result,
  onPatchBrand,
  traceId,
}: {
  content: string;
  result?: MainAgentResult;
  onPatchBrand?: (nodeId: string, brand: string) => void;
  traceId?: string;
}) {
  return (
    <div className="agent-bubble-content">
      {traceId && <Tag color="blue">traceId: {traceId}</Tag>}
      <p>{content}</p>
      {result?.missingSlots.length ? (
        <div className="agent-missing-slots">
          <strong>需要补充</strong>
          <span>{result.missingSlots.join("、")}</span>
        </div>
      ) : null}
      {result && result.intent !== "unknown" && (
        <ResultInspector
          onPatchBrand={onPatchBrand}
          result={result}
        />
      )}
    </div>
  );
}

export function AgentMain({ onShowResume = () => undefined }: { onShowResume?: () => void }) {
  const [session, setSession] = useState<AgentSessionState>(() => createAgentSession());
  const [draft, setDraft] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState("");
  const [isThinking, setIsThinking] = useState(false);
  const [streamPreview, setStreamPreview] = useState("");
  const [agentState, setAgentState] = useState<AgentStatePayload | null>(null);
  const [runtimeComponents, setRuntimeComponents] = useState<AgentRuntimeComponent[]>([]);
  const [pendingUserInput, setPendingUserInput] = useState("");
  const [failedInput, setFailedInput] = useState("");
  const [isOnline, setIsOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  const [runtimeEvents, setRuntimeEvents] = useState<RuntimeEventLog[]>([]);
  const [replayIndex, setReplayIndex] = useState<number | null>(null);
  const [isReplaying, setIsReplaying] = useState(false);
  const [historySessions, setHistorySessions] = useState<HistorySessionItem[]>([]);
  const [isHistoryLoading, setIsHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const activeRequestRef = useRef<AbortController | null>(null);

  const latestResult = session.latestResult;
  const sessionMessages = session.messages ?? [];
  const sessionPendingSlots = session.pendingSlots ?? [];
  const sessionTraces = session.traces ?? [];
  const latestResultMessageId = [...sessionMessages].reverse().find((message) => message.result)?.id;
  const displayedRuntimeEvents = replayIndex === null ? runtimeEvents : runtimeEvents.slice(0, replayIndex);
  const shouldShowRuntimePanel = isThinking || Boolean(failedInput) || runtimeEvents.length > 0;
  const activeTrace = sessionTraces.find((trace) => trace.traceId === session.activeTraceId);

  useEffect(() => {
    function updateOnlineState() {
      setIsOnline(navigator.onLine);
    }

    window.addEventListener("online", updateOnlineState);
    window.addEventListener("offline", updateOnlineState);
    return () => {
      window.removeEventListener("online", updateOnlineState);
      window.removeEventListener("offline", updateOnlineState);
      activeRequestRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    void loadHistory();
  }, []);

  async function loadHistory() {
    setIsHistoryLoading(true);
    setHistoryError("");
    try {
      const data = await getHistory({
        userId: session.userId,
        sceneId: session.sceneId,
        limit: 20,
      });
      setHistorySessions(data as HistorySessionItem[]);
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : "历史会话加载失败");
    } finally {
      setIsHistoryLoading(false);
    }
  }

  function clearRuntimeState() {
    setConfirmed(false);
    setConfirmError("");
    setStreamPreview("");
    setAgentState(null);
    setRuntimeComponents([]);
    setRuntimeEvents([]);
    setReplayIndex(null);
    setIsReplaying(false);
    setPendingUserInput("");
    setFailedInput("");
  }

  function patchSessionBrand(nodeId: string, brand: string) {
    if (isMockAgentMode) {
      if (isThinking) return;
      const index = latestResult?.conditions.findIndex((condition) => condition.nodeId === nodeId) ?? -1;
      if (index >= 0) void sendToServer(`将第${index + 1}个条件的品牌改成${brand}`);
      return;
    }
    setConfirmed(false);
    setConfirmError("");
    setSession((prev) => ({
      ...prev,
      latestResult: prev.latestResult ? patchResultBrand(prev.latestResult, nodeId, brand) : prev.latestResult,
      messages: prev.messages.map((message) =>
        message.result
          ? {
              ...message,
              result: patchResultBrand(message.result, nodeId, brand),
            }
          : message,
      ),
    }));
  }

  function appendRuntimeEvent(event: Omit<RuntimeEventLog, "id" | "at">) {
    setRuntimeEvents((prev) => [
      ...prev,
      {
        ...event,
        id: `evt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        at: Date.now(),
      },
    ]);
  }

  async function replayRuntimeEvents() {
    if (runtimeEvents.length === 0 || isReplaying) return;
    setIsReplaying(true);
    setReplayIndex(0);
    for (let index = 1; index <= runtimeEvents.length; index += 1) {
      setReplayIndex(index);
      await new Promise((resolve) => setTimeout(resolve, 520));
    }
    await new Promise((resolve) => setTimeout(resolve, 360));
    setReplayIndex(null);
    setIsReplaying(false);
  }

  const promptItems = useMemo<PromptsItemType[]>(
    () =>
      crowdAgentSamples.map((sample, index) => ({
        key: sample,
        icon: index % 2 === 0 ? <DatabaseOutlined /> : <ApiOutlined />,
        label: sample,
        description: index % 2 === 0 ? "标签圈人示例" : "模型/组合圈人示例",
      })),
    [],
  );

  const bubbleItems = useMemo<BubbleItemType[]>(
    () => [
      // {
      //   key: "welcome",
      //   role: "ai",
      //   content: (
      //     <MessageContent content="你好，我可以把自然语言圈人需求拆解成主 Agent 路由、子 Agent 解析和最终圈人协议。你可以直接输入需求，或点击下方示例开始。" />
      //   ),
      // },
      ...sessionMessages.map<BubbleItemType>((message) => ({
        key: message.id,
        role: message.role === "assistant" ? "ai" : "user",
        content: (
          <MessageContent
            content={message.content}
            onPatchBrand={patchSessionBrand}
            result={message.result}
            traceId={message.traceId}
          />
        ),
      })),
      ...(pendingUserInput
        ? [
            {
              key: "pending-user",
              role: "user",
              content: <MessageContent content={pendingUserInput} />,
            } satisfies BubbleItemType,
          ]
        : []),
      ...(shouldShowRuntimePanel
        ? [
            {
              key: "runtime-status",
              role: "ai",
              loading: isThinking && runtimeComponents.length === 0 && !streamPreview,
              streaming: isThinking,
              content: (
                <RuntimePanel
                  components={runtimeComponents}
                  confirmed={confirmed}
                  confirmError={confirmError}
                  events={displayedRuntimeEvents}
                  isConfirming={isConfirming}
                  isReplaying={isReplaying}
                  onConfirmCreateCrowd={confirmCreateCrowd}
                  onReplay={replayRuntimeEvents}
                  result={latestResult}
                  state={agentState}
                  streamPreview={streamPreview}
                />
              ),
            } satisfies BubbleItemType,
          ]
        : []),
    ],
    [
      agentState,
      confirmed,
      confirmError,
      displayedRuntimeEvents,
      failedInput,
      isConfirming,
      isReplaying,
      isThinking,
      latestResult,
      pendingUserInput,
      runtimeComponents,
      sessionMessages,
      shouldShowRuntimePanel,
      streamPreview,
    ],
  );

  async function sendToServer(content: string) {
    const shouldRenderRuntime = isLikelyCrowdRequest(content);
    setConfirmed(false);
    setConfirmError("");
    setIsThinking(true);
    setPendingUserInput(content);
    setFailedInput("");
    setAgentState(
      shouldRenderRuntime
        ? {
            status: "pending",
            label: "Pending",
            description: isMockAgentMode ? "输入已提交，等待浏览器 Mock 事件流。" : "输入已提交，等待 SSE 返回状态事件。",
          }
        : null,
    );
    setRuntimeComponents([]);
    setRuntimeEvents(
      shouldRenderRuntime
        ? [
            {
              id: `evt_${Date.now().toString(36)}_local`,
              at: Date.now(),
              kind: "state",
              title: "本地提交",
              detail: "用户输入已进入前端发送队列，等待 SSE 连接。",
              status: "pending",
            },
          ]
        : [],
    );
    setReplayIndex(null);
    setIsReplaying(false);
    setStreamPreview("");
    if (!isOnline && !isMockAgentMode) {
      setIsThinking(false);
      setFailedInput(content);
      setAgentState({
        status: "output-error",
        label: "网络已断开",
        description: "浏览器处于离线状态，本轮 SSE 尚未提交。恢复网络后可以重试本轮输入。",
      });
      appendRuntimeEvent({
        kind: "error",
        title: "网络已断开",
        detail: "浏览器离线，本轮 SSE 尚未提交。",
        status: "output-error",
      });
      setRuntimeComponents((prev) => [
        ...prev.filter((component) => component.id !== "network-recovery"),
        {
          id: "network-recovery",
          type: "result",
          label: "SSE 恢复建议",
          status: "output-error",
          output: {
            strategy: "保留用户输入和已收事件；恢复网络后用同一 sessionId 重试。",
            retryInput: content,
          },
        },
      ]);
      return;
    }

    activeRequestRef.current?.abort();
    const controller = new AbortController();
    activeRequestRef.current = controller;

    try {
      await sendAgentMessageSSE(
        {
          sessionId: session.sessionId,
          message: content,
          userId: session.userId,
          sceneId: session.sceneId,
        },
        (sseEvent) => {
          if (sseEvent.event === "state") {
            if (!shouldRenderRuntime) return;
            setAgentState(sseEvent.data);
            appendRuntimeEvent({
              kind: "state",
              title: sseEvent.data.label,
              detail: sseEvent.data.description ?? "状态已更新。",
              status: sseEvent.data.status,
            });
          }
          if (sseEvent.event === "component") {
            if (!shouldRenderRuntime) return;
            if (sseEvent.data.id === "request") return;
            setRuntimeComponents((prev) => {
              const next = prev.filter((component) => component.id !== sseEvent.data.id);
              return [...next, sseEvent.data];
            });
            appendRuntimeEvent({
              kind: "component",
              title: `${readableComponentType(sseEvent.data.type)} / ${sseEvent.data.label}`,
              detail: `组件 ${sseEvent.data.id} 更新为 ${sseEvent.data.status}。`,
              status: sseEvent.data.status,
            });
          }
          if (sseEvent.event === "token") {
            if (!shouldRenderRuntime) return;
            setStreamPreview((prev) => `${prev}${sseEvent.data.token}`);
          }
          if (sseEvent.event === "result") {
            setSession(sseEvent.data.session);
            setPendingUserInput("");
            setFailedInput("");
            if (sseEvent.data.result.intent !== "unknown") {
              setRuntimeComponents((prev) => {
                const next = prev.filter((component) => component.id !== requestQueueComponent.id);
                return [requestQueueComponent, ...next];
              });
            }
            if (shouldRenderRuntime) {
              appendRuntimeEvent({
                kind: "result",
                title: "结构化结果返回",
                detail: `session 已更新，当前路由：${sseEvent.data.result.intentLabel}。`,
                status: sseEvent.data.result.canCreate || sseEvent.data.result.intent === "unknown" ? "output-available" : "needs-input",
              });
            }
          }
          if (sseEvent.event === "error") {
            setAgentState({
              status: "output-error",
              label: "服务端错误",
              description: sseEvent.data.message,
            });
            setStreamPreview(`服务端错误：${sseEvent.data.message}`);
            appendRuntimeEvent({
              kind: "error",
              title: "服务端错误",
              detail: sseEvent.data.message,
              status: "output-error",
            });
          }
          if (sseEvent.event === "done") {
            if (!shouldRenderRuntime) return;
            setAgentState((prev) => ({
              status: "done",
              label: "SSE 完成",
              description: prev?.description ?? "本轮事件流已结束。",
            }));
            appendRuntimeEvent({
              kind: "done",
              title: "SSE 完成",
              detail: "本轮事件流已收到 done，可以复盘时间线。",
              status: "done",
            });
          }
        },
        { signal: controller.signal },
      );
      await loadHistory();
    } catch (error) {
      if (controller.signal.aborted) return;
      const message = error instanceof Error ? error.message : "SSE 连接中断";
      setFailedInput(content);
      setAgentState({
        status: "output-error",
        label: "SSE 连接中断",
        description: `本轮工作流未收到 done/result，已保留当前状态。原因：${message}`,
      });
      appendRuntimeEvent({
        kind: "error",
        title: "SSE 连接中断",
        detail: message,
        status: "output-error",
      });
      setRuntimeComponents((prev) => [
        ...prev.filter((component) => component.id !== "network-recovery"),
        {
          id: "network-recovery",
          type: "result",
          label: "SSE 断线恢复",
          status: "output-error",
          output: {
            strategy: "生产环境建议用 runId + event sequence + checkpoint 做断点续传；当前 mock 支持用同一输入重试。",
            retryInput: content,
            receivedComponents: prev.map((component) => component.id),
          },
        },
      ]);
    } finally {
      if (activeRequestRef.current === controller) {
        activeRequestRef.current = null;
      }
      setIsThinking(false);
    }
  }

  async function submitMessage(content: string) {
    const value = content.trim();
    if (!value || isThinking) return;
    setDraft("");
    await sendToServer(value);
  }

  async function sendSample(sample: string) {
    if (isThinking) return;
    await sendToServer(sample);
  }

  async function retryFailedInput() {
    if (!failedInput || isThinking) return;
    const input = failedInput;
    await sendToServer(input);
  }

  function resetSession() {
    activeRequestRef.current?.abort();
    setSession(createAgentSession());
    setDraft("");
    clearRuntimeState();
  }

  async function openHistorySession(sessionId: string) {
    if (sessionId === session.sessionId || isThinking) return;
    setIsHistoryLoading(true);
    setHistoryError("");
    try {
      const data = await getHistory({
        userId: session.userId,
        sceneId: session.sceneId,
        sessionId,
      });
      if (!data) {
        setHistoryError("没有找到这条历史会话");
        return;
      }
      setSession((prev) => normalizeAgentSession(data, prev));
      setDraft("");
      clearRuntimeState();
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : "历史会话加载失败");
    } finally {
      setIsHistoryLoading(false);
    }
  }

  async function confirmCreateCrowd() {
    if (!latestResult?.canCreate || isConfirming) return;
    setIsConfirming(true);
    setConfirmError("");
    try {
      await confirmCrowdMemory({
        sessionId: session.sessionId,
        userId: session.userId,
        sceneId: session.sceneId,
      });
      setConfirmed(true);
    } catch (error) {
      setConfirmed(false);
      setConfirmError(error instanceof Error ? error.message : "确认创建失败");
    } finally {
      setIsConfirming(false);
    }
  }

  const conversationItems = useMemo(
    () => [
      {
        key: session.sessionId,
        label: latestResult ? latestResult.intentLabel : "当前圈人会话",
        icon: <RobotOutlined />,
        group: "进行中",
      },
      ...historySessions
        .filter((item) => item.sessionId !== session.sessionId)
        .map((item) => ({
          key: item.sessionId,
          label: item.title || item.latestResult?.intentLabel || "历史会话",
          icon: <FieldTimeOutlined />,
          group: "历史会话",
        })),
    ],
    [historySessions, latestResult, session.sessionId],
  );

  return (
    <ConfigProvider
      theme={{
        token: {
          colorPrimary: "#1d7f68",
          borderRadius: 8,
          colorBgLayout: "#f3f6f5",
          fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, PingFang SC, Microsoft YaHei, sans-serif",
        },
      }}
    >
      <XProvider>
        <main className="agent-page">
          <header className="agent-topbar">
            <div>
              <div className="agent-kicker">AI Crowd Agent</div>
              <h1>自然语言圈人工作台</h1>
            </div>
            <Space>

              <Button icon={<PlusOutlined />} onClick={resetSession}>
                新会话
              </Button>
            </Space>
          </header>

          <section className="agent-shell">
            <aside className="agent-sidebar">
              <div className="agent-sidebar-title">
                <RobotOutlined />
                <span>会话</span>
              </div>
              <Conversations
                activeKey={session.sessionId}
                items={conversationItems}
                groupable
                onActiveChange={openHistorySession}
                className="agent-conversations"
                creation={{ onClick: resetSession, label: "新建圈人会话" }}
              />
              <div className="agent-history-meta">
                <span>{isHistoryLoading ? "历史加载中" : `${historySessions.length} 条历史会话`}</span>
                <Button loading={isHistoryLoading} onClick={() => void loadHistory()} size="small">
                  刷新
                </Button>
              </div>
              {historyError && <p className="agent-history-error">{historyError}</p>}

              <div className="agent-state-panel">
                <span>多轮状态</span>
                <strong>{sessionPendingSlots.length ? "等待补充参数" : "可继续输入"}</strong>
                <p>历史消息：{sessionMessages.length}</p>
                <p>待补充：{sessionPendingSlots.length ? sessionPendingSlots.join("、") : "无"}</p>
                <p>当前 traceId：{session.activeTraceId ?? "无"}</p>
                <p>Trace 数量：{sessionTraces.length}</p>
                <p>DAG：{activeTrace ? `${activeTrace.nodes.length} nodes / ${activeTrace.edges.length} edges` : "无"}</p>
                <p className={isOnline ? "agent-online" : "agent-offline"}>
                  <WifiOutlined /> {isMockAgentMode ? "Mock 接口：浏览器本地模拟" : `SSE 网络：${isOnline ? "在线" : "离线"}`}
                </p>
              </div>

              <div className="agent-route-list">
                {["MainAgent 意图识别", "标签圈人子 Agent", "算法模型子 Agent", "固定组合 Skill Agent", "用户确认创建"].map((item, index) => (
                  <div className="agent-route-step" key={item}>
                    <span>{index + 1}</span>
                    <p>{item}</p>
                  </div>
                ))}
              </div>
            </aside>

            <section className="agent-workbench">
              <div className="agent-chat-head">
                <div>
                  <div className="agent-section-title">
                    <RobotOutlined />
                    <span>Agent 对话</span>
                  </div>
                  <p>{isMockAgentMode ? "Mock 交互演示：支持输入、示例、多轮补充、品牌修改、模拟确认及本页会话历史。所有结果均为演示数据，不调用真实 API；刷新页面清空历史。" : "输入自然语言需求，SSE 会实时流式返回推理片段和结构化圈人结果。"}</p>
                </div>
                {latestResult && latestResult.intent !== "unknown" && (
                  <Tag color={latestResult.canCreate ? "success" : "warning"}>{latestResult.canCreate ? "可创建" : "需补充"}</Tag>
                )}
              </div>

              <Prompts
                title="推荐圈人需求"
                items={promptItems}
                wrap
                fadeIn
                onItemClick={({ data }) => sendSample(data.key)}
                className="agent-prompts"
              />

              <div className="agent-message-list">
                <Bubble.List
                  autoScroll
                  items={bubbleItems}
                  role={{
                    ai: {
                      placement: "start",
                      variant: "outlined",
                      avatar: <RobotOutlined />,
                      typing: { effect: "fade-in", interval: 24 },
                    },
                    user: {
                      placement: "end",
                      variant: "filled",
                      avatar: <UserOutlined />,
                    },
                  }}
                />
              </div>

              <Sender
                value={draft}
                loading={isThinking}
                submitType="enter"
                autoSize={{ minRows: 2, maxRows: 5 }}
                placeholder={isMockAgentMode ? "输入圈人需求，体验 Mock 圈人流程..." : "输入圈人需求，或补充上轮缺失参数..."}
                onChange={(value) => setDraft(value)}
                onSubmit={submitMessage}
                onCancel={() => activeRequestRef.current?.abort()}
                prefix={<SendOutlined />}
                footer={
                  <div className="agent-sender-footer">
                    <span>Enter 发送，Shift + Enter 换行{isMockAgentMode ? " · Mock 数据，仅供演示" : ""}</span>
                    {latestResult?.warnings.map((warning) => (
                      <Tag color="gold" key={warning}>
                        {warning}
                      </Tag>
                    ))}
                  </div>
                }
                className="agent-sender"
              />

              {failedInput && (
                <div className="agent-actions">
                  <div>
                    <span className="agent-warning-inline">本轮 SSE 中断，已保留输入和状态。</span>
                  </div>
                  <Space>
                    <Button disabled={(!isOnline && !isMockAgentMode) || isThinking} onClick={retryFailedInput}>
                      重试本轮
                    </Button>
                  </Space>
                </div>
              )}
            </section>
          </section>
        </main>
      </XProvider>
    </ConfigProvider>
  );
}
