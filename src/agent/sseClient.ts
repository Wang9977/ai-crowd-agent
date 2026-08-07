import type { AgentSessionState, MainAgentResult } from "./types";

export type AgentRuntimeStatus =
  | "submitted"
  | "pending"
  | "input-streaming"
  | "input-available"
  | "running"
  | "output-available"
  | "output-error"
  | "done";

export type AgentComponentStatus = "pending" | "active" | "running" | "complete" | "completed" | AgentRuntimeStatus;

export interface AgentRuntimeStep {
  title: string;
  status: AgentComponentStatus;
  description?: string;
}

export interface AgentRuntimeComponent {
  id: string;
  type: "reasoning" | "tool" | "plan" | "queue" | "result";
  label: string;
  status: AgentComponentStatus;
  description?: string;
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
  steps?: AgentRuntimeStep[];
  items?: Array<{ title: string; status: AgentComponentStatus; description?: string }>;
}

export interface AgentStatePayload {
  status: AgentRuntimeStatus;
  label: string;
  description?: string;
}

export type AgentSSEEvent =
  | { event: "session"; data: { sessionId: string } }
  | { event: "state"; data: AgentStatePayload }
  | { event: "component"; data: AgentRuntimeComponent }
  | { event: "token"; data: { token: string } }
  | { event: "trace"; data: unknown }
  | { event: "message"; data: { role: "assistant"; content: string } }
  | { event: "result"; data: { session: AgentSessionState; result: MainAgentResult } }
  | { event: "error"; data: { message: string } }
  | { event: "done"; data: { ok: boolean } };

function parseSSEBlock(block: string): AgentSSEEvent | null {
  const eventLine = block.split("\n").find((line) => line.startsWith("event:"));
  const dataLine = block.split("\n").find((line) => line.startsWith("data:"));
  if (!eventLine || !dataLine) return null;

  const event = eventLine.slice(6).trim() as AgentSSEEvent["event"];
  const data = JSON.parse(dataLine.slice(5).trim());
  return { event, data } as AgentSSEEvent;
}

export async function sendAgentMessageSSE(
  payload: { sessionId?: string; message: string; userId?: string; sceneId?: string },
  onEvent: (event: AgentSSEEvent) => void,
  options?: { signal?: AbortSignal },
) {
  const response = await fetch("http://127.0.0.1:8787/api/agent/chat/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: options?.signal,
  });

  if (!response.ok || !response.body) {
    throw new Error(`Agent SSE failed: ${response.status}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";

    for (const block of blocks) {
      const event = parseSSEBlock(block);
      if (event) onEvent(event);
    }
  }

  if (buffer.trim()) {
    const event = parseSSEBlock(buffer);
    if (event) onEvent(event);
  }
}
