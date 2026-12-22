# 前端转全栈 & Agent 开发：Phase 1 核心工程概念拆解

这份文档专门对照本仓库的实际源码，把你最关心的 5 个核心工程环节讲透。

---

## 1. 后端服务怎么组织？（`src/runtime.ts` & `src/server/app.ts`）

前端写页面习惯把逻辑写在组件里；写后端最重要的是**把“HTTP 传输层”和“核心业务逻辑”拆开**：

* `src/runtime.ts` 是**装配入口（Composition Root）**：统一初始化配置、数据库、迁移、工具和模型。
* `src/server/app.ts` 只负责三件事：收 HTTP 请求 → 用 Zod 校验参数 → 调核心函数并把结果吐出去。
* **好处**：同一个 `runAgentStream` 核心函数，既能被 HTTP Server 调用，也能被 CLI 调用，还能在 Vitest 里不启端口直接单测。

---

## 2. 数据库怎么连、表建在哪、为什么开 WAL？（`src/db/`）

* **连接与防锁库（`src/db/client.ts`）**：
  SQLite 默认模式下“读和写会互相阻塞”。开启 `PRAGMA journal_mode = WAL` + `busy_timeout = 5000` 后，你可以一边开着 `pnpm dev` 跑 HTTP 服务，一边在另一个终端用 `pnpm cli` 查库，不会动不动报 `SQLITE_BUSY`。
* **表结构版本化（`src/db/migrations/001_init.sql` & `src/db/migrate.ts`）**：
  千万不要手工在客户端里建表。所有建表和改表都写成按编号递增的 `.sql` 文件，启动时自动跑 `runMigrations(db)` 并在 `schema_migrations` 表里打卡——这样换任何一台电脑 `git clone` 下来直接就能跑。
* **Repository 模式（`src/db/repositories.ts`）**：
  把所有 SQL 语句关在 `AgentRepository` 里。未来如果业务做大要从 SQLite 迁到 PostgreSQL，业务层的 Agent Loop 一行都不用改。

---

## 3. 原生 Agent Loop 到底长什么样？（`src/core/loop.ts`）

打开 `src/core/loop.ts`，核心就是一个透明的 `while (step < maxSteps)` 循环：

1. 把当前会话历史 + 可用工具的 JSON Schema 发给 LLM；
2. 如果 LLM 返回了纯文本且没有 `toolCalls` → 任务完成，写入数据库并结束循环；
3. 如果 LLM 返回了 `toolCalls` → 用 Zod 校验参数 → 执行工具 → 把工具结果作为 `role: 'tool'` 消息写回历史 → 进入下一轮循环；
4. **两条工程底线**：
   * 必须有 `maxSteps` 熔断，防止模型犯傻陷入死循环烧光 API 费用；
   * 工具校验或执行报错时，**不要直接让整个进程崩溃**，而是把错误 JSON 当作工具结果喂回给模型，让它有机会自我修正。

---

## 4. 流式接口（SSE）怎么从后端一路推到前端/SDK？（`src/server/app.ts` & `src/sdk/client.ts`）

为什么 Agent 接口一定要流式？因为一个多步任务可能要跑 15–60 秒，用户等一个白屏转圈体验极差。

这里的优雅设计是用 TypeScript 原生的 **`AsyncGenerator`（`async function*`）** 贯通全链路：
* `runAgentStream` 每完成一步（`step`、`thought`、`tool_call`、`tool_result`、`delta`、`done`）就 `yield` 一个事件；
* **CLI 消费它**：直接 `for await (const event of runAgentStream(...))` 打印到终端；
* **HTTP 接口消费它**：在 Hono 的 `streamSSE` 里把每个事件写为标准 `event: ...\ndata: {...}\n\n` 帧；
* **SDK / 前端消费它**：`PersonalAgentClient.streamTask` 用 `fetch` + `ReadableStream` 解析回同一个 `AgentEvent` 异步迭代器。

---

## 5. 实时环境探测与本机 CLI 调度（`src/probe/environment.ts` & `src/providers/cli-runner.ts`）

你不想被绑死在单一工具里，所以底座在调度前会实时“体检”：
* 通过 `which` / `--version` 检查 `codex`、`agy`、`claude`、`git`、`playwright` 是否在 `PATH` 上；
* 只检测 `GEMINI_API_KEY` 等环境变量是否已配置（绝不在响应中泄露真实密钥）；
* 拉起本机 CLI 时使用 `child_process.spawn(binary, args, { shell: false })` + 超时控制，**禁止拼字符串走 shell**，防止参数里带特殊字符导致命令注入。
