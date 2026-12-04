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

标签权限与 RAG 候选配置：

```bash
# 可选；不配置时使用本地 mock 标签目录
export TAG_AUTH_API_URL=https://your-domain.example.com/api/authorized-tags
export TAG_AUTH_API_TOKEN=your_token

# 默认 0，即始终使用向量 RAG；仅小型本地调试可调大以跳过检索
export TAG_PROMPT_ALL_THRESHOLD=0

# 可选；授权标签数超过阈值时，只把 RAG TopK 候选放入 prompt
export TAG_PROMPT_TOP_K=20

# 完整 RAG：Postgres 需要已安装 pgvector，服务启动后会自动 CREATE EXTENSION/建表/建 HNSW 索引
export RAG_EMBEDDING_MODEL=text-embedding-v4
export RAG_EMBEDDING_DIMENSION=1024
export RAG_EMBEDDING_BATCH_SIZE=10

# 每日全量标签源；接口应返回 TagDefinition[] 或 { tags: TagDefinition[] }
export TAG_CATALOG_API_URL=https://your-domain.example.com/api/tags
export TAG_CATALOG_API_TOKEN=your_token
export RAG_SYNC_TIMEZONE=Asia/Shanghai
export CRON_SECRET=your_cron_secret
```

行为标签品牌类目解析配置：

```bash
# 可选；不配置时使用本地 mock 品牌类目目录
export BRAND_CATEGORY_API_URL=https://your-domain.example.com/api/brand-category/resolve
export BRAND_CATEGORY_API_TOKEN=your_token
```

长期记忆使用 Postgres：

```bash
export DATABASE_URL=postgres://user:password@localhost:5432/ai_crowd_agent

# 云数据库或需要 TLS 时可选
export DATABASE_SSL=true
```

配置后，server 启动会自动创建：

- `agent_memories`：长期记忆规则，用户点击“确认创建人群”后写入
- `agent_session_history`：历史会话快照，每轮 SSE 完成后 upsert

每轮新建圈人链路执行前会召回 `agent_memories` 中的长期记忆。历史会话可以通过接口查询：

```bash
curl "http://127.0.0.1:8787/api/agent/history?userId=operator_lucas&sceneId=retail_marketing&limit=20"
```

查询某个会话详情：

```bash
curl "http://127.0.0.1:8787/api/agent/history?userId=operator_lucas&sceneId=retail_marketing&sessionId=your_session_id"
```

生产短期记忆使用 Redis：

```bash
export REDIS_URL=redis://localhost:6379
export SESSION_TTL_SECONDS=86400
```

配置后，当前会话状态会保存到 Redis key `agent:session:{sessionId}`，并按 TTL 自动过期。不配置 `REDIS_URL` 时会回退到本地内存 Map，只适合本地开发。

## 运行安全与失败策略

- 低置信度：任一标签条件置信度低于 `AGENT_MIN_CONFIDENCE`（默认 `0.72`）时禁止创建，返回人工确认提示。
- 工具失败：鉴权服务失败时 fail-closed（授权标签为空）；品牌类目服务失败时返回未解析并触发补槽；LLM 失败时降级到本地确定性归一化或固定回复。
- 超时与重试：外部工具默认 8 秒超时，最多 3 次，指数退避并带随机抖动；仅 GET/HEAD 默认重试，LLM 请求显式允许重试且不执行写操作。
- 最大迭代：LangGraph `recursionLimit` 默认 12，防止异常循环消耗资源。
- 权限边界：场景必须在 `AGENT_ALLOWED_SCENES` 白名单中；用户与场景 ID 严格校验；标签协议只能来自当前用户、当前场景的授权标签。鉴权系统不可用时不回退到本地标签。
- 可观测性：SSE 继续输出 state/component/trace；服务端额外输出 JSON Lines `agent_tool_metric` 和 `agent_degradation`，包含工具、耗时、尝试次数、结果与错误码，且不记录 token、prompt 或用户隐私数据。

### 标签 RAG 链路

标签向量库采用每日全量快照，而不是在线请求时懒更新。每天北京时间凌晨 2 点，服务从 `TAG_CATALOG_API_URL` 获取数据库中的全量标签，仅将标签名称和描述通过 DashScope Embedding 接口向量化，并在单个数据库事务中重建当天 `agent_tag_embeddings_daily` 快照。只有向量条数与当天全量标签数完全一致时才提交；任意批次失败会整体回滚，在线查询不会读到半成品。成功后删除旧日期快照，因此向量库只保留当天全量标签。

在线检索只读取状态为 `active` 的当天快照，使用 pgvector HNSW 与余弦距离召回，再与关键词召回通过加权 RRF 重排。向量查询仍按当前用户、场景的授权 `tagCode` 过滤。当天快照不可用时输出 `agent_degradation` 并降级到授权范围内的关键词检索。

常驻 Node 服务通过进程内调度器按 `RAG_SYNC_TIMEZONE` 的 02:00 执行；Vercel 使用 UTC `0 18 * * *` 调用 `/api/rag/sync`。数据库事务级 advisory lock 防止多实例重复重建。也可以携带 `Authorization: Bearer $CRON_SECRET` 手动触发该接口。

```bash
export AGENT_MIN_CONFIDENCE=0.72
export AGENT_MAX_ITERATIONS=12
export AGENT_MAX_INPUT_CHARS=4000
export AGENT_TOOL_TIMEOUT_MS=8000
export AGENT_TOOL_MAX_ATTEMPTS=3
export AGENT_ALLOWED_SCENES=retail_marketing
```

## GitHub Pages Mock 交互演示

在仓库的 **Settings → Pages** 中，选择 **Deploy from a branch → `gh-pages` → `/ (root)`**。发布分支只存放构建产物和 `.nojekyll` 文件，不包含 Node 服务。

```bash
VITE_STATIC_PREVIEW=true npm run build -- --base /ai-crowd-agent/
```

更新演示时，将 `build/` 的内容和空的 `.nojekyll` 文件发布到 `gh-pages` 根目录。`VITE_STATIC_PREVIEW=true` 会将聊天事件流、历史查询和确认接口替换为浏览器内 Mock，不会请求 `localhost` 或真实 API；不设置该标记时仍使用正常后端。

演示支持输入和推荐示例、多轮补槽、品牌修改、模拟确认、新会话和当前页面内的历史切换。Mock 复用本地标签解析规则，并使用示例品牌/类目编码和模拟人数；模型/Skill 结果也仅为演示，不调用真实模型、不执行 SQL、不创建真实人群、不写入长期记忆。历史仅保存在当前页面内存，刷新后清空。

可以输入“圈选浏览用户”，再补充“小米手机”体验补槽；点击结果中的品牌按钮会重新解析指定条件。Mock 仅支持示例词表和有限规则，不是通用自然语言理解服务，无法识别的标签/参数需要改写。本地完整体验仍按上面的 Run 指南启动。

## 产品方案文档

从传统三栏圈人页面（选授权标签、填参、拖拽交并差、规则转 SQL 创建人群包）升级为圈人 Agent 的需求、用户分析、竞品、PRD、执行计划、版本演进与效果验证，见 [`docs/product/`](./docs/product/README.md)。方案以复用原有业务后端为目标；业务基线、当前仓库原型、规划建议和模拟效果数据已分别标注，不代表已接入生产链路或取得实际收益。
