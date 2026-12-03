import "dotenv/config";
import { createServer } from "node:http";
import { ensureStoresInitialized, handleAgentRequest } from "./httpHandler";
import { startDailyRagScheduler } from "./ragSyncService";

const port = Number(process.env.AGENT_SERVER_PORT ?? 8787);

void ensureStoresInitialized();
startDailyRagScheduler();

createServer(handleAgentRequest).listen(port, "127.0.0.1", () => {
  console.log(`AI Crowd Agent SSE server listening on http://127.0.0.1:${port}`);
});
