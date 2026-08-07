import { createAgentSession } from "../src/agent";
import type { AgentSessionState } from "../src/agent";

const sessions = new Map<string, AgentSessionState>();

export function getSession(sessionId?: string, userId = "operator_lucas", sceneId = "retail_marketing") {
  if (sessionId && sessions.has(sessionId)) {
    return sessions.get(sessionId)!;
  }
  const session = createAgentSession(userId, sceneId);
  sessions.set(session.sessionId, session);
  return session;
}

export function saveSession(session: AgentSessionState) {
  sessions.set(session.sessionId, session);
}
