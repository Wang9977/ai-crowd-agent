# AI Crowd Agent

独立的 AI 圈人 Agent 项目，包含：

- React 对话式前端
- Node SSE Agent 服务
- LangGraph.js 主 Agent 工作流
- 三个子 Agent：标签圈人、算法模型圈人、固定标签组合 Skill
- MockLLM 流式 token 输出，无需 `DASHSCOPE_API_KEY` 也能运行

## Run

```bash
npm install
npm run dev
npm run dev:agent
```

前端默认运行在 `http://127.0.0.1:3001/`。

Agent SSE 服务默认运行在 `http://127.0.0.1:8787/api/agent/chat/stream`。

如需接入申请的大模型（阿里云 DashScope OpenAI-compatible 模式）：

```bash
export DASHSCOPE_API_KEY=your_key
export DASHSCOPE_BASE_URL=your_workspace_base
export DASHSCOPE_MODEL=qwen3.8-max
npm run dev:agent
```

