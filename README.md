# personal-agent

一个面向个人工作流与工程交付的**私有 Agent 调度底座**（TypeScript / Node.js，内置 HTTP/SSE 后端、SQLite 持久化、CLI、SDK 与实时环境探测器）。

---

## 为什么建这个仓库？

1. **工程基本功（Phase 1）**：用最干净、无重框架黑盒的 TypeScript，把后端服务、SQLite（WAL + 版本化迁移 + FTS5 检索）、流式接口（SSE）、CLI/SDK 入口与原生 Agent `while` 循环一次打通。
2. **真实日常交付（Phase 2）**：拒绝停留在 Demo——接入你的私有知识库与代码仓，自动探测本机已安装的引擎（**Codex CLI / Antigravity (`agy`) / Gemini API / Playwright Web CLI**），打通 `一句话需求 → 查知识库与代码仓 → 出 TRD → 调度引擎改前后端代码 → 跑测试与 E2E 验证` 的真实闭环。
3. **个人生产力与前沿实验田（Phase 3）**：沉淀可复用的方法论与多模型评测集，随时拿自己的真实任务验证行业新范式，并可通过 SDK/HTTP 无缝接入外部协作平台。

---

## 60 秒快速启动

> 新手/首次上手建议先看 👉 **[配置与数据库落地手册（docs/SETUP_AND_DB_GUIDE.md）](./docs/SETUP_AND_DB_GUIDE.md)**：详细讲清了 SQLite 存在哪儿、怎么打开看数据、`.env` 哪些必填哪些选填，以及本机 `codex` / `agy` / `GEMINI_API_KEY` 如何接入。

要求：`Node.js >= 22`、`pnpm`

```bash
# 1. 安装依赖
pnpm install

# 2. 拷贝环境变量模板（不填 API Key 也能先用内置 MockProvider 零成本跑通全部链路）
cp .env.example .env

# 3. 实时检测你电脑上的引擎（Codex / AGY / Git / Playwright / Gemini API）
pnpm probe

# 4. 在终端里直接跑通一次原生 Agent Loop（含工具调用 + SQLite 持久化）
pnpm cli run "帮我检测当前环境有哪些 CLI 引擎"
pnpm cli run "记住：我们的前端项目统一使用 pnpm 和 TypeScript"
pnpm cli run "搜索笔记 TypeScript"

# 5. 启动后端服务与 Personal Agent Workbench 可视化工作台
pnpm dev
# 打开浏览器访问：
# - http://127.0.0.1:3456        主工作台（多轮对话 + 单轮/会话组 Trace 瀑布图 + 节点输入输出透视 + 单工具调试 + 知识库）
# - http://127.0.0.1:3456/docs   交互式 OpenAPI 接口调试台（对标 FastAPI /docs）
```

### 切换到真实 Gemini API

在 `.env` 中填入你的 `GEMINI_API_KEY`：

```env
LLM_PROVIDER=auto
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-2.5-flash
```

重启后系统会自动从 `MockProvider` 切换到原生 `GeminiProvider`（支持 Function Calling 工具调用）。

---

## 项目结构与推荐阅读顺序（20 分钟吃透后端 + Agent 原理）

如果你是前端研发第一次系统看后端与 Agent 工程，建议按以下顺序读源码（每个文件都在 80–200 行之间，无黑盒）：

1. **配置与数据库层**
   * `src/config.ts` — 用 Zod 校验环境变量
   * `src/db/migrations/001_init.sql` & `002_trace_spans.sql` — 5 张核心业务表（`sessions`, `messages`, `task_runs`, `trace_spans`, `memory_notes`）+ FTS5 全文检索触发器
   * `src/db/client.ts` & `src/db/migrate.ts` — SQLite WAL 模式连接与幂等版本迁移
   * `src/db/repositories.ts` — 数据访问层（隔离 SQL，支持中英文混合检索与单轮/会话组 Trace 查询）
2. **实时环境探测与多引擎层**
   * `src/probe/environment.ts` — 实时探测 `codex` / `agy` / `claude` / `git` / `playwright` 与 API Key，并给出路由建议
   * `src/providers/gemini.ts` — 原生 Fetch 对接 Gemini Function Calling
   * `src/providers/cli-runner.ts` — 安全拉起本机 `codex` / `agy` 子进程（无 shell 注入）
3. **工具系统与原生 Agent Loop**
   * `src/tools/registry.ts` & `src/tools/builtin.ts` — Zod 参数校验、安全工作区读文件、知识库读写与受控 CLI 派发
   * `src/core/loop.ts` — **全仓核心**：透明的原生 `while` 循环、每个 LLM/工具节点的毫秒级 Trace Span 录制、`maxSteps` 熔断与 `AsyncGenerator` 事件流
4. **入口层（HTTP/SSE + OpenAPI `/docs` + Workbench 前端 + SDK + CLI）**
   * `src/server/app.ts` & `src/server/openapi.ts` — Hono 后端接口、单工具独立执行、`/docs` 接口调试台与 `POST /api/tasks/stream` 真实 SSE 推流
   * `src/web/` (`index.html`, `styles.css`, `app.js`) — 零构建、零额外依赖的 **Personal Agent Workbench** 前端工作台
   * `src/sdk/client.ts` — 零依赖 TypeScript SDK，给外部协作平台或前端应用直接调用
   * `src/cli/index.ts` — 终端命令行入口

更多设计解析见 [docs/LEARNING_GUIDE.md](./docs/LEARNING_GUIDE.md)，三阶段演进计划见 [docs/ROADMAP.md](./docs/ROADMAP.md)。

---

## SDK 调用示例（接入协作平台 / 前端项目）

```ts
import { PersonalAgentClient } from './src/index.js';

const client = new PersonalAgentClient({ baseUrl: 'http://127.0.0.1:3456' });

for await (const event of client.streamTask({
  query: '帮我检测当前环境有哪些 CLI 引擎',
})) {
  if (event.type === 'tool_call') {
    console.log('Calling tool:', event.name, event.arguments);
  } else if (event.type === 'delta') {
    process.stdout.write(event.text);
  }
}
```

---

## 常用开发命令

```bash
pnpm probe       # 检测本机引擎与路由建议
pnpm dev         # 启动带热重载的 HTTP/SSE 后端与调试台
pnpm cli help    # 查看全部 CLI 命令
pnpm typecheck   # TypeScript 严格类型检查
pnpm test        # 运行全套单测与端到端测试（DB / Probe / Loop / SSE+SDK / CLI）
pnpm build       # 编译生产产物到 dist/
```

---

## 开发与注释约定（长期生效）

为保证仓库每一段代码都易读、可学、可交接的，所有后续开发（包括你本机用 Codex / AGY 协作开发）统一遵循 **[AGENTS.md](./AGENTS.md)** 中的三项约定：

1. **三层中文注释不偷懒**：每个文件有文件级说明，每个函数/方法有中文 JSDoc（用途、参数、返回值、边界/副作用），关键工程细节配行级“为什么”注释。
2. **配置与数据库变更同步文档**：新增环境变量同步更新 `.env.example` 与 `docs/SETUP_AND_DB_GUIDE.md`；表变更统一走 `src/db/migrations/` 编号 SQL。
3. **每次迭代交付三段式产物**：完成后明确交代「做了什么 + 你的待办清单 + 你可能关心的内容」，且确保 `pnpm typecheck && pnpm test && pnpm build` 全绿。

