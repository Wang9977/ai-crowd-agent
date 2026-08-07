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
  createAgentSession,
  crowdAgentSamples,
  sendAgentMessageSSE,
  type AgentRuntimeComponent,
  type AgentRuntimeStatus,
  type AgentStatePayload,
  type AgentSessionState,
  type MainAgentResult,
  type ParsedTagCondition,
  type ProtocolNode,
} from "../agent";
import "./AgentDemo.css";

function formatParams(params: ParsedTagCondition["params"]) {
  const entries = Object.entries(params);
  if (entries.length === 0) return "待补充";
  return entries.map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join("/") : value}`).join("；");
}

function countProtocolTags(protocol: ProtocolNode[]) {
  return protocol.filter((node) => node.type === 2).length;
}

const brandOptions = ["小米", "华为", "苹果"];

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

  next.structuredOutput = {
    ...next.structuredOutput,
    dsl: next.dsl,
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
  "output-error": { label: "Needs input", color: "error" },
  done: { label: "Done", color: "success" },
};

function componentStatusColor(status: AgentRuntimeComponent["status"]) {
  if (status === "pending") return "default";
  if (status === "active" || status === "running" || status === "input-streaming") return "processing";
  if (status === "output-error") return "error";
  if (status === "output-available" || status === "complete" || status === "completed" || status === "done") return "success";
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

function RuntimeComponentCard({ component }: { component: AgentRuntimeComponent }) {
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

function RuntimePanel({
  state,
  components,
  streamPreview,
  events,
  isReplaying,
  onReplay,
}: {
  state: AgentStatePayload | null;
  components: AgentRuntimeComponent[];
  streamPreview: string;
  events: RuntimeEventLog[];
  isReplaying: boolean;
  onReplay: () => void;
}) {
  const status = state?.status ?? "pending";
  const meta = runtimeStatusMeta[status];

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
                {event.status && <Tag color={event.status === "output-error" ? "error" : event.status === "done" ? "success" : "processing"}>{event.status}</Tag>}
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
              <span>Reasoning</span>
              <strong>LLM Token Stream</strong>
            </div>
            <Tag color="processing">streaming</Tag>
          </header>
          <p className="agent-runtime-description">{streamPreview}</p>
        </section>
      )}
      {components.length > 0 && (
        <div className="agent-runtime-components">
          {components.map((component) => (
            <RuntimeComponentCard component={component} key={component.id} />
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
  const completion = result.canCreate ? 100 : Math.max(28, 100 - result.missingSlots.length * 24);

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

      <div className="agent-completion">
        <span>创建就绪度</span>
        <Progress percent={completion} status={result.canCreate ? "success" : "active"} />
      </div>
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
      {result && <ResultInspector onPatchBrand={onPatchBrand} result={result} />}
    </div>
  );
}

export function AgentDemo({ onShowResume }: { onShowResume: () => void }) {
  const [session, setSession] = useState<AgentSessionState>(() => createAgentSession());
  const [draft, setDraft] = useState("");
  const [confirmed, setConfirmed] = useState(false);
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
  const activeRequestRef = useRef<AbortController | null>(null);

  const latestResult = session.latestResult;
  const displayedRuntimeEvents = replayIndex === null ? runtimeEvents : runtimeEvents.slice(0, replayIndex);
  const shouldShowRuntimePanel = isThinking || Boolean(failedInput) || runtimeEvents.length > 0;
  const activeTrace = session.traces?.find((trace) => trace.traceId === session.activeTraceId);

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

  function patchSessionBrand(nodeId: string, brand: string) {
    setConfirmed(false);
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
      {
        key: "welcome",
        role: "ai",
        content: (
          <MessageContent content="你好，我可以把自然语言圈人需求拆解成主 Agent 路由、子 Agent 解析和最终圈人协议。你可以直接输入需求，或点击下方示例开始。" />
        ),
      },
      ...session.messages.map<BubbleItemType>((message) => ({
        key: message.id,
        role: message.role === "assistant" ? "ai" : "user",
        content: <MessageContent content={message.content} onPatchBrand={patchSessionBrand} result={message.result} traceId={message.traceId} />,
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
                  events={displayedRuntimeEvents}
                  isReplaying={isReplaying}
                  onReplay={replayRuntimeEvents}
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
      displayedRuntimeEvents,
      failedInput,
      isReplaying,
      isThinking,
      pendingUserInput,
      runtimeComponents,
      session.messages,
      shouldShowRuntimePanel,
      streamPreview,
    ],
  );

  async function sendToServer(content: string) {
    setConfirmed(false);
    setIsThinking(true);
    setPendingUserInput(content);
    setFailedInput("");
    setAgentState({
      status: "pending",
      label: "Pending",
      description: "输入已提交，等待 mock SSE 返回状态事件。",
    });
    setRuntimeComponents([
      {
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
    ]);
    setRuntimeEvents([
      {
        id: `evt_${Date.now().toString(36)}_local`,
        at: Date.now(),
        kind: "state",
        title: "本地提交",
        detail: "用户输入已进入前端发送队列，等待 SSE 连接。",
        status: "pending",
      },
    ]);
    setReplayIndex(null);
    setIsReplaying(false);
    setStreamPreview("");
    if (!isOnline) {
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
            setAgentState(sseEvent.data);
            appendRuntimeEvent({
              kind: "state",
              title: sseEvent.data.label,
              detail: sseEvent.data.description ?? "状态已更新。",
              status: sseEvent.data.status,
            });
          }
          if (sseEvent.event === "component") {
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
            setStreamPreview((prev) => `${prev}${sseEvent.data.token}`);
          }
          if (sseEvent.event === "result") {
            setSession(sseEvent.data.session);
            setPendingUserInput("");
            setFailedInput("");
            appendRuntimeEvent({
              kind: "result",
              title: "结构化结果返回",
              detail: `session 已更新，当前路由：${sseEvent.data.result.intentLabel}。`,
              status: sseEvent.data.result.canCreate ? "output-available" : "output-error",
            });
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
    setSession(createAgentSession());
    setDraft("");
    setConfirmed(false);
    setStreamPreview("");
    setAgentState(null);
    setRuntimeComponents([]);
    setRuntimeEvents([]);
    setReplayIndex(null);
    setIsReplaying(false);
    setPendingUserInput("");
    setFailedInput("");
  }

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
              <Tooltip title="保留当前窗口，打开辅助材料">
                <Button onClick={onShowResume}>查看简历</Button>
              </Tooltip>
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
                items={[
                  {
                    key: session.sessionId,
                    label: latestResult ? latestResult.intentLabel : "当前圈人会话",
                    icon: <RobotOutlined />,
                    group: "进行中",
                  },
                ]}
                groupable
                className="agent-conversations"
                creation={{ onClick: resetSession, label: "新建圈人会话" }}
              />

              <div className="agent-state-panel">
                <span>多轮状态</span>
                <strong>{session.pendingSlots.length ? "等待补充参数" : "可继续输入"}</strong>
                <p>历史消息：{session.messages.length}</p>
                <p>待补充：{session.pendingSlots.length ? session.pendingSlots.join("、") : "无"}</p>
                <p>当前 traceId：{session.activeTraceId ?? "无"}</p>
                <p>Trace 数量：{session.traces?.length ?? 0}</p>
                <p>DAG：{activeTrace ? `${activeTrace.nodes.length} nodes / ${activeTrace.edges.length} edges` : "无"}</p>
                <p className={isOnline ? "agent-online" : "agent-offline"}>
                  <WifiOutlined /> SSE 网络：{isOnline ? "在线" : "离线"}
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
                  <p>输入自然语言需求，SSE 会实时流式返回推理片段和结构化圈人结果。</p>
                </div>
                {latestResult && <Tag color={latestResult.canCreate ? "success" : "warning"}>{latestResult.canCreate ? "可创建" : "需补充"}</Tag>}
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
                placeholder="输入圈人需求，或补充上轮缺失参数..."
                onChange={(value) => setDraft(value)}
                onSubmit={submitMessage}
                onCancel={() => setIsThinking(false)}
                prefix={<SendOutlined />}
                footer={
                  <div className="agent-sender-footer">
                    <span>Enter 发送，Shift + Enter 换行</span>
                    {latestResult?.warnings.map((warning) => (
                      <Tag color="gold" key={warning}>
                        {warning}
                      </Tag>
                    ))}
                  </div>
                }
                className="agent-sender"
              />

              <div className="agent-actions">
                <div>
                  {confirmed && <span className="agent-success">已创建人群：协议已提交，等待下游任务调度。</span>}
                  {failedInput && <span className="agent-warning-inline">本轮 SSE 中断，已保留输入和状态。</span>}
                </div>
                <Space>
                  {failedInput && (
                    <Button disabled={!isOnline || isThinking} onClick={retryFailedInput}>
                      重试本轮
                    </Button>
                  )}
                  <Button type="primary" icon={<CheckCircleOutlined />} disabled={!latestResult?.canCreate} onClick={() => setConfirmed(true)}>
                    确认创建人群
                  </Button>
                </Space>
              </div>
            </section>
          </section>
        </main>
      </XProvider>
    </ConfigProvider>
  );
}
