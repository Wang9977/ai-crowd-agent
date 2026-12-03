import type { IncomingMessage, ServerResponse } from "node:http";
import { handleAgentRequest } from "../server/httpHandler";

export default function handler(req: IncomingMessage, res: ServerResponse) {
  return handleAgentRequest(req, res);
}
