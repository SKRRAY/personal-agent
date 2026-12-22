# 配置与数据库落地手册（保姆级说明）

这份文档专门回答刚开始上手后端与 Agent 工程时最常见的三个实操问题：
1. **数据库到底是怎么连的？数据文件存在哪儿了？怎么直接打开看里面的数据？**
2. **`.env` 里这么多配置项，我到底必须配什么、可以不配什么？**
3. **我电脑上装的 Codex CLI、Antigravity (`agy`) 和 Gemini API 是怎么接入进来的？**

---

## 一、数据库详解：怎么接的、接哪儿去了、怎么看数据

### 1. 我需要先安装 MySQL / PostgreSQL 吗？
**完全不需要。** Phase 1 采用的是 **SQLite（`better-sqlite3`）**——它不是一个需要后台常驻的数据库服务进程，而是一个**直接嵌在 Node.js 里的单文件数据库**。

### 2. 数据库文件最终落在了哪里？
看 `.env` 中的 `DATABASE_PATH`：
* 默认值是 `./data/agent.db`（经过 `src/config.ts` 自动解析为绝对路径：`<你的项目根目录>/data/agent.db`）。
* 你**不需要**自己建 `data/` 目录，也**不需要**手工执行 SQL 建表。
* 只要你第一次运行 `pnpm dev` 或 `pnpm cli run ...`，程序启动链路会自动完成三件事（代码见 `src/runtime.ts`）：
  1. `openDatabase(config.databasePath)`：自动创建 `data/` 目录并生成 `agent.db`，同时开启 `WAL` 并发模式与外键约束；
  2. `runMigrations(db)`：读取 `src/db/migrations/001_init.sql` 自动建好全部表和索引，并在 `schema_migrations` 表里记账；
  3. 后续每次重启都会跳过已执行过的迁移脚本，**原有数据 100% 保留**。

> **小知识**：运行起来后你会看到 `data/` 目录下出现 `agent.db`、`agent.db-wal`、`agent.db-shm` 三个文件。后两个是 SQLite WAL 并发模式的正常临时日志文件，已被 `.gitignore` 忽略，不要手动删除。

### 3. 里面到底建了哪几张表？
全部定义都在 `src/db/migrations/001_init.sql` 与 `002_trace_spans.sql`：

| 表名 | 存什么数据 | 你的实际用途 |
| :--- | :--- | :--- |
| `sessions` | 每次对话/任务的线程元信息 | 区分来自 `cli` / `web` / `sdk` 的不同对话 |
| `messages` | 完整聊天记录（含模型调了什么工具、工具返回了什么） | 多轮追问时还原上下文、排查模型为什么答错 |
| `task_runs` | 每次 Agent 执行的审计日志（模型、步数、状态、耗时 ms） | 复盘调度耗时与失败率 |
| `trace_spans` | 每次 Loop 内部单个 LLM / 工具节点的耗时、状态、完整输入输出与 Token | 驱动前端单轮/会话组 Trace 耗时瀑布图与节点透视镜 |
| `memory_notes` | 你的个人知识库笔记（标题、正文、标签） | 存你的规范、项目背景、历史 TRD 片段 |
| `memory_notes_fts` | SQLite 内置 FTS5 全文检索索引 | 由数据库触发器自动维护，用来秒搜笔记 |
| `schema_migrations` | 迁移版本账本 | 记录哪些 `.sql` 迁移脚本已经跑过 |

### 4. 我想直观看到数据库里的表和数据，怎么打开？
推荐 3 种最顺手的方式（任选其一）：
* **方式 A（推荐，VS Code / Cursor 插件）**：安装 **SQLite Viewer** 插件，直接双击项目里的 `data/agent.db` 就能像 Excel 一样查看所有表。
* **方式 B（桌面专业工具）**：用 **TablePlus** 或 **DB Browser for SQLite** 直接拖拽打开 `data/agent.db`。
* **方式 C（命令行快速查）**：
  ```bash
  sqlite3 data/agent.db ".tables"
  sqlite3 data/agent.db "SELECT id, title, channel, updated_at FROM sessions;"
  sqlite3 data/agent.db "SELECT id, title, tags FROM memory_notes;"
  ```

### 5. 备份与未来迁移到云端 PostgreSQL
* **单机热备**（随时可跑，不会锁坏库）：
  ```bash
  sqlite3 data/agent.db ".backup ./data/agent-backup-$(date +%F).db"
  ```
* **未来怎么切 PostgreSQL**：所有 SQL 都被隔离在 `src/db/repositories.ts` 这一个文件里，Agent Loop、HTTP 接口、SDK 和 CLI 都不碰 SQL；等以后多人并发或商业化时，只需替换这一层的数据库实现。

---

## 二、`.env` 配置清单：哪些必填，哪些先不管

先在项目根目录复制模板：
```bash
cp .env.example .env
```

| 配置项 | 必填吗？ | 默认值 | 什么时候需要改它？ |
| :--- | :--- | :--- | :--- |
| `GEMINI_API_KEY` | **想跑真模型时必填** | 空（自动走 Mock） | 填入你在 Google AI Studio 拿到的 Key，系统自动从 Mock 切到真实 Gemini API |
| `GEMINI_MODEL` | 选填 | `gemini-2.5-flash` | 日常快跑用 `flash`；需要深度写 TRD/架构规划可切 `gemini-2.5-pro` |
| `LLM_PROVIDER` | 选填 | `auto` | 保持 `auto` 即可；想强制省钱调试写 `mock` |
| `DATABASE_PATH` | 选填 | `./data/agent.db` | 想把个人库长期存到固定目录（如 `~/.personal-agent/agent.db`）时改它 |
| `WORKSPACE_ROOT` | 选填 | `.`（当前项目） | **很实用**：以后想让 Agent 读你公司的前端/后端代码仓时，改成那个仓库的绝对路径 |
| `PORT` / `HOST` | 选填 | `3456` / `127.0.0.1` | 只有本机 3456 端口被占用、或部署到云服务器时才需要改 |
| `AGENT_MAX_STEPS` | 选填 | `8` | 复杂多步任务步数不够时可调大到 `12`~`15` |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` | 选填 | 空 | 目前无需填写，留作 Phase 2 多模型路由与探测扩展 |

---

## 三、如何连接你本机的 Codex CLI 与 Antigravity (`agy`)

不需要在 `.env` 里额外写路径！只要你在自己的终端里能直接敲出 `codex --version` 或 `agy --version`，我们的探测器就会自动识别它们：

```bash
pnpm probe
```

输出会明确告诉你每个引擎的状态和路由建议：
* 如果 `Codex CLI` 或 `Antigravity CLI` 显示 **`[READY]`**：说明底座已经找到它们的安装路径，随时可以通过 `dispatch_cli_engine` 工具调度。
* 如果某一个明明装了却显示 **`[MISSING]`**：说明它所在的目录还没加进你当前终端的 `PATH`（比如装在 `~/.local/bin` 或 npm 全局目录里）。在终端运行 `which codex` / `which agy` 确认路径并加入 `~/.zshrc` 或 `~/.bashrc` 后重开终端即可。
* **安全保护说明**：Phase 1 里 `dispatch_cli_engine` 工具默认开启 `dryRun: true`（先检查可用性并预览将要执行的命令，不会擅自改你的代码仓）；进入 Phase 2 后我们会给它加上“审批确认后正式执行”的完整闭环。
