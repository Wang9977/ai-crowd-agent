import { fetchWithPolicy, recordDegradation } from "./runtimePolicy";

export interface LLMNormalizeResult {
  normalizedInput: string;
  reasoning: string;
  usedModel: boolean;
}

export interface LLMChatResult {
  answer: string;
  usedModel: boolean;
}

interface ChatChunk {
  choices?: Array<{
    delta?: {
      content?: string;
      reasoning_content?: string;
    };
  }>;
}

function extractJson(text: string) {
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) return null;
  try {
    return JSON.parse(jsonMatch[0]) as Partial<LLMNormalizeResult>;
  } catch {
    return null;
  }
}

function buildMockNormalizePayload(input: string, context: string): LLMNormalizeResult {
  const mergedInput = context && input.length <= 24 ? `${context}，补充条件：${input}` : input;
  let normalizedInput = mergedInput
    .replace(/帮我|请|麻烦|找出|找一批/g, "")
    .replace(/但/g, "但")
    .trim();

  if (/小米手机/.test(normalizedInput) && !/数码|手机/.test(normalizedInput.replace(/小米手机/g, ""))) {
    normalizedInput = `${normalizedInput}，品类为数码`;
  }
  if (/高价值|核心用户/.test(normalizedInput) && !/A/.test(normalizedInput)) {
    normalizedInput = `${normalizedInput}，用户等级A`;
  }
  if (/复购人群/.test(normalizedInput) && !/近30天购买/.test(normalizedInput)) {
    normalizedInput = "创建复购人群，近30天购买且近7天活跃的高价值用户";
  }

  return {
    normalizedInput,
    reasoning: "MockLLM 根据历史上下文归一化用户表达，并补齐可推断的品牌、品类或高频人群语义。",
    usedModel: false,
  };
}

async function streamMockJson(payload: LLMNormalizeResult, onToken?: (token: string) => void) {
  const content = JSON.stringify(
    {
      normalizedInput: payload.normalizedInput,
      reasoning: payload.reasoning,
    },
    null,
    2,
  );

  for (let index = 0; index < content.length; index += 12) {
    const token = content.slice(index, index + 12);
    onToken?.(token);
    await new Promise((resolve) => setTimeout(resolve, 18));
  }
}

async function readOpenAICompatibleStream(response: Response, onToken?: (token: string) => void) {
  const reader = response.body?.getReader();
  if (!reader) return "";

  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      if (data === "[DONE]") continue;
      try {
        const chunk = JSON.parse(data) as ChatChunk;
        const token = chunk.choices?.[0]?.delta?.content ?? "";
        if (token) {
          content += token;
          onToken?.(token);
        }
      } catch {
        // Ignore malformed provider keep-alive chunks.
      }
    }
  }

  return content;
}

export async function normalizeWithLLM(input: string, context: string, onToken?: (token: string) => void): Promise<LLMNormalizeResult> {
  const apiKey = process.env.DASHSCOPE_API_KEY;
  if (!apiKey) {
    const mockPayload = buildMockNormalizePayload(input, context);
    await streamMockJson(mockPayload, onToken);
    return mockPayload;
  }


  const baseUrl = process.env.DASHSCOPE_BASE_URL ??"";
  const model = process.env.DASHSCOPE_MODEL ?? "qwen3.8-max";
  if (!baseUrl) {
    const mockPayload = buildMockNormalizePayload(input, context);
    return {
      ...mockPayload,
      reasoning: "未配置 DASHSCOPE_BASE_URL，回退本地链路。",
    };
  }
  const endpoint = `${baseUrl.replace(/\/$/, "")}/chat/completions`;

  let response: Response;
  try {
    response = await fetchWithPolicy("llm", endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      stream: true,
      enable_thinking: true,
      temperature: 0.1,
      messages: [
        {
          role: "system",
          content:
            "你是京东零售 AI 圈人 Agent 的语义归一化节点。只输出 JSON，不要 Markdown。字段：normalizedInput 表示补全后的中文圈人需求；reasoning 简短说明归一化依据。不要编造不存在的标签，只保留用户表达中的业务信息。",
        },
        {
          role: "user",
          content: `历史上下文：${context || "无"}\n本轮输入：${input}`,
        },
      ],
    }),
    }, { retryUnsafe: true });
  } catch (error) {
    recordDegradation("llm", error instanceof Error ? error.message : "unknown_error");
    const mockPayload = buildMockNormalizePayload(input, context);
    return { ...mockPayload, reasoning: "大模型调用超时或不可用，已降级为本地确定性归一化。" };
  }

  if (!response.ok) {
    return {
      normalizedInput: input,
      reasoning: `大模型接口失败：${response.status} ${response.statusText}，回退本地链路。`,
      usedModel: false,
    };
  }

  const text = await readOpenAICompatibleStream(response, onToken);
  const parsed = extractJson(text);

  return {
    normalizedInput: parsed?.normalizedInput || input,
    reasoning: parsed?.reasoning || "模型完成语义归一化。",
    usedModel: true,
  };
}

export async function chatWithLLM(input: string, context: string, onToken?: (token: string) => void): Promise<LLMChatResult> {
  const apiKey = process.env.DASHSCOPE_API_KEY;
  const baseUrl = process.env.DASHSCOPE_BASE_URL ?? "";
  const model = process.env.DASHSCOPE_MODEL ?? "qwen3.8-max";

  if (!apiKey || !baseUrl) {
    const answer = "你好，我是 AI 圈人 Agent。除了帮你创建人群，也可以回答一些产品使用和业务规则问题。";
    onToken?.(answer);
    return { answer, usedModel: false };
  }

  let response: Response;
  try {
    response = await fetchWithPolicy("llm", `${baseUrl.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      stream: true,
      enable_thinking: true,
      temperature: 0.6,
      messages: [
        {
          role: "system",
          content:
            "你是京东零售 AI 圈人 Agent 的通用助手。当前用户输入不是创建人群需求时，直接自然回复。不要输出圈人协议，不要假装已创建人群；如果用户想创建人群，引导他说清人群目标、行为、时间、品牌或类目。",
        },
        {
          role: "user",
          content: `历史上下文：${context || "无"}\n用户输入：${input}`,
        },
      ],
    }),
    }, { retryUnsafe: true });
  } catch (error) {
    recordDegradation("llm", error instanceof Error ? error.message : "unknown_error");
    return { answer: "模型服务暂时不可用。你可以继续描述圈选目标，我会保留当前上下文。", usedModel: false };
  }

  if (!response.ok) {
    return {
      answer: `大模型接口失败：${response.status} ${response.statusText}。你可以继续描述想圈选的人群目标，我会帮你生成协议。`,
      usedModel: false,
    };
  }

  const answer = await readOpenAICompatibleStream(response, onToken);
  return {
    answer: answer || "我在，你可以继续说。",
    usedModel: true,
  };
}
