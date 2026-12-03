import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { createAgentSession } from "../src/agent/conversationAgent";
import { validateAgentResult } from "../src/agent/services/resultPolicy";
import type { CrowdIntent, SubAgentResult } from "../src/agent/types";
import { getSession, saveSession } from "../server/sessionStore";
import { prepareTagAccessContext } from "../server/tagAccessService";

const originalTagAuthUrl = process.env.TAG_AUTH_API_URL;
let authServer: ReturnType<typeof createServer>;

before(async () => {
  authServer = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ tags: [] }));
  });
  await new Promise<void>((resolve) => authServer.listen(0, "127.0.0.1", resolve));
  const address = authServer.address();
  if (!address || typeof address === "string") throw new Error("test_server_address_unavailable");
  process.env.TAG_AUTH_API_URL = `http://127.0.0.1:${address.port}/authorized-tags`;
});

after(async () => {
  if (originalTagAuthUrl === undefined) delete process.env.TAG_AUTH_API_URL;
  else process.env.TAG_AUTH_API_URL = originalTagAuthUrl;
  await new Promise<void>((resolve, reject) => authServer.close((error) => (error ? reject(error) : resolve())));
});

test("remote empty tag authorization remains empty", async () => {
  const context = await prepareTagAccessContext("创建手机人群", "operator_a", "retail_marketing");
  assert.equal(context.source, "api");
  assert.deepEqual(context.authorizedTags, []);
  assert.deepEqual(context.promptTags, []);
});

test("session cannot be read by another principal", async () => {
  const session = createAgentSession("operator_a", "retail_marketing");
  await saveSession(session);
  await assert.rejects(() => getSession(session.sessionId, "operator_b", "retail_marketing"), /session_forbidden/);
});

function result(overrides: Partial<SubAgentResult> = {}): SubAgentResult {
  return {
    handledBy: "tag_crowd",
    answer: "",
    dsl: [],
    conditions: [],
    condition: [],
    protocol: [],
    missingSlots: [],
    ui: [],
    trace: [],
    ...overrides,
  };
}

test("tag creation requires an executable protocol", () => {
  const validation = validateAgentResult("tag_crowd", result());
  assert.equal(validation.canCreate, false);
  assert.match(validation.warnings.join(" "), /未生成可执行/);
});

test("non-tag agents retain their current task-based creation contract", () => {
  for (const intent of ["model_crowd", "preset_skill"] satisfies CrowdIntent[]) {
    assert.equal(validateAgentResult(intent, result({ handledBy: intent })).canCreate, true);
  }
});
