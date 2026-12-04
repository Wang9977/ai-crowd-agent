import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { createMockAgentApi } from "../src/agent/mockAgentApi";
import { crowdAgentSamples } from "../src/agent/mainAgent";
import { sendAgentMessageSSE } from "../src/agent/sseClient";
import type { AgentSSEEvent } from "../src/agent/sseClient";
import type { AgentSessionState } from "../src/agent/types";

before(() => {
  mock.method(globalThis, "fetch", () => {
    throw new Error("Mock mode must not make network requests");
  });
});
after(() => mock.restoreAll());

async function send(api: ReturnType<typeof createMockAgentApi>, message: string, sessionId?: string) {
  let session: AgentSessionState | undefined;
  const events: AgentSSEEvent[] = [];
  await api.sendMessage({ message, sessionId }, (event) => {
    events.push(event);
    if (event.event === "result") session = event.data.session;
  });
  assert.ok(session);
  return { session, events };
}

test("mock chat emits streamed results with resolved demo conditions and trace", async () => {
  const api = createMockAgentApi();
  const { session, events } = await send(api, crowdAgentSamples[0]);
  assert.equal(session.latestResult?.canCreate, true);
  assert.equal(session.latestResult?.conditions.length, 2);
  assert.deepEqual(session.latestResult.conditions.map((condition) => condition.params.time), [60, 30]);
  assert.ok(session.latestResult.conditions.every((condition) => condition.params.brandCode === 11));
  assert.match(session.latestResult.answer, /Mock/);
  assert.equal(session.traces.length, 1);
  assert.equal(events[0].event, "session");
  assert.ok(events.some((event) => event.event === "token"));
  assert.ok(events.some((event) => event.event === "component"));
  assert.equal(events.at(-2)?.event, "result");
  assert.equal(events.at(-1)?.event, "done");
});

test("all recommended routes can be demonstrated without a backend", async () => {
  const api = createMockAgentApi();
  for (const [index, input] of crowdAgentSamples.entries()) {
    const { session } = await send(api, input);
    assert.equal(session.latestResult?.canCreate, true, input);
    if (index === 1) assert.equal(session.latestResult.conditions.length, 3);
    const confirmation = await api.confirm({ sessionId: session.sessionId });
    assert.match(confirmation.id, /^mock_crowd_/);
  }
});

test("mock slot filling, history isolation and confirmation remain consistent", async () => {
  const api = createMockAgentApi();
  const first = await send(api, "圈选浏览用户");
  assert.equal(first.session.latestResult?.canCreate, false);
  assert.ok(first.session.pendingSlots.length > 0);
  await assert.rejects(api.confirm({ sessionId: first.session.sessionId }), /补齐参数/);
  const second = await send(api, "小米手机", first.session.sessionId);
  assert.equal(second.session.latestResult?.canCreate, true);
  assert.equal(second.session.latestResult.conditions.length, 1);
  assert.equal(second.session.latestResult.conditions[0].tagCode, "browse_behavior");
  assert.equal(second.session.messages.length, 5);
  const confirmed = await api.confirm({ sessionId: second.session.sessionId });
  assert.deepEqual(await api.confirm({ sessionId: second.session.sessionId }), confirmed);

  const history = await api.getHistory({});
  assert.ok(Array.isArray(history));
  assert.equal(history.length, 1);
  assert.match(history[0].title, /Mock/);
  const detail = await api.getHistory({ sessionId: second.session.sessionId });
  assert.ok(detail && !Array.isArray(detail));
  detail.messages.length = 0;
  const reread = await api.getHistory({ sessionId: second.session.sessionId });
  assert.ok(reread && !Array.isArray(reread));
  assert.equal(reread.messages.length, 5);
  assert.deepEqual(await api.getHistory({ userId: "another_user" }), []);
  await assert.rejects(api.getHistory({ sessionId: second.session.sessionId, userId: "another_user" }), /forbidden/);
  await assert.rejects(api.confirm({ sessionId: second.session.sessionId, userId: "another_user" }), /forbidden/);
  assert.equal(await api.getHistory({ sessionId: "unknown" }), null);
});

test("a brand change reparses the selected condition and leaves other brands intact", async () => {
  const api = createMockAgentApi();
  const first = await send(api, crowdAgentSamples[0]);
  const second = await send(api, "将第1个条件的品牌改成华为", first.session.sessionId);
  assert.deepEqual(second.session.latestResult?.conditions.map((condition) => condition.params.brandCode), [13, 11]);
  assert.deepEqual(second.session.latestResult?.condition.filter((node) => node.type === "tag").map((node) => node.brandName), ["华为", "小米"]);
});

test("abort stops mock events and does not commit a partial turn", async () => {
  const api = createMockAgentApi();
  const controller = new AbortController();
  const events: AgentSSEEvent[] = [];
  await assert.rejects(
    api.sendMessage({ message: crowdAgentSamples[0] }, (event) => {
      events.push(event);
      if (event.event === "state") controller.abort();
    }, { signal: controller.signal }),
    { name: "AbortError" },
  );
  assert.ok(events.every((event) => event.event !== "result" && event.event !== "done"));
  assert.deepEqual(await api.getHistory({}), []);
});

test("unsupported input and model slot answers are not treated as real execution", async () => {
  const api = createMockAgentApi();
  const chat = await send(api, "你好");
  assert.equal(chat.session.latestResult?.intent, "unknown");
  assert.equal(chat.session.latestResult.canCreate, false);
  await assert.rejects(api.confirm({ sessionId: chat.session.sessionId }), /补齐参数/);
  const model = await send(api, "用流失预测模型圈人");
  assert.equal(model.session.latestResult?.canCreate, false);
  const filled = await send(api, "80%", model.session.sessionId);
  assert.equal(filled.session.latestResult?.intent, "model_crowd");
  assert.equal(filled.session.latestResult.canCreate, true);
});

test("normal mode still calls the HTTP SSE endpoint", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    assert.match(String(input), /\/api\/agent\/chat\/stream$/);
    return new Response('event: done\ndata: {"ok":true}\n\n');
  });
  try {
    const events: AgentSSEEvent[] = [];
    await sendAgentMessageSSE({ message: "test" }, (event) => events.push(event));
    assert.deepEqual(events, [{ event: "done", data: { ok: true } }]);
  } finally {
    fetchMock.mock.restore();
  }
});
