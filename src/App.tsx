import { AgentDemo } from "./components/AgentDemo";

export default function App() {
  return <AgentDemo onShowResume={() => window.open("/Users/lucaschang/github/resume", "_blank")} />;
}
