export type ToolName = "llm" | "embedding" | "tag_auth" | "tag_catalog" | "brand_category";

export interface ToolCallMetrics { tool: ToolName; ok: boolean; attempts: number; durationMs: number; degraded: boolean; errorCode?: string }

function numberEnv(name: string, fallback: number, min: number, max: number) {
  const value = Number(process.env[name] ?? fallback);
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function integerEnv(name: string, fallback: number, min: number, max: number) {
  return Math.round(numberEnv(name, fallback, min, max));
}

export const runtimePolicy = {
  lowConfidenceThreshold: numberEnv("AGENT_MIN_CONFIDENCE", 0.72, 0, 1),
  maxIterations: integerEnv("AGENT_MAX_ITERATIONS", 12, 1, 50),
  maxInputChars: integerEnv("AGENT_MAX_INPUT_CHARS", 4_000, 1, 20_000),
  toolTimeoutMs: integerEnv("AGENT_TOOL_TIMEOUT_MS", 8_000, 100, 60_000),
  toolMaxAttempts: integerEnv("AGENT_TOOL_MAX_ATTEMPTS", 3, 1, 5),
} as const;

function emitMetric(metric: ToolCallMetrics) {
  console.info(JSON.stringify({ type: "agent_tool_metric", timestamp: new Date().toISOString(), ...metric }));
}

export async function fetchWithPolicy(tool: ToolName, input: string | URL, init: RequestInit = {}, options: { retryUnsafe?: boolean; timeoutMs?: number; maxAttempts?: number } = {}) {
  const startedAt = Date.now();
  const method = (init.method ?? "GET").toUpperCase();
  const maxAttempts = method === "GET" || method === "HEAD" || options.retryUnsafe ? options.maxAttempts ?? runtimePolicy.toolMaxAttempts : 1;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? runtimePolicy.toolTimeoutMs);
    try {
      const response = await fetch(input, { ...init, signal: controller.signal });
      if (response.ok || response.status < 500 || attempt === maxAttempts) {
        emitMetric({ tool, ok: response.ok, attempts: attempt, durationMs: Date.now() - startedAt, degraded: false, errorCode: response.ok ? undefined : `http_${response.status}` });
        return response;
      }
      lastError = new Error(`retryable HTTP ${response.status}`);
    } catch (error) { lastError = error; if (attempt === maxAttempts) break; }
    finally { clearTimeout(timeout); }
    await new Promise((resolve) => setTimeout(resolve, Math.min(1_000, 150 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 100)));
  }
  const code = lastError instanceof DOMException && lastError.name === "AbortError" ? "timeout" : lastError instanceof Error ? lastError.name : "unknown";
  emitMetric({ tool, ok: false, attempts: maxAttempts, durationMs: Date.now() - startedAt, degraded: true, errorCode: code });
  throw lastError instanceof Error ? lastError : new Error(`${tool} failed`);
}

export function recordDegradation(tool: ToolName, reason: string) {
  console.warn(JSON.stringify({ type: "agent_degradation", timestamp: new Date().toISOString(), tool, reason }));
}

export function validatePrincipal(userId: string, sceneId: string) {
  const safeId = /^[a-zA-Z0-9:_-]{1,128}$/;
  if (!safeId.test(userId) || !safeId.test(sceneId)) throw new Error("invalid_principal");
  const allowedScenes = (process.env.AGENT_ALLOWED_SCENES ?? "retail_marketing").split(",").map((item) => item.trim()).filter(Boolean);
  if (!allowedScenes.includes(sceneId)) throw new Error("scene_forbidden");
}
