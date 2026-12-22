# Personal Agent Roadmap

这是一份务实的三阶段演进路线：**先吃透工程基本功 → 再杀入真实日常交付找短板 → 最后沉淀可复用底座与评测方法论。**

---

## Phase 1：工程地基与 Agent 祛魅（已完成初始骨架）

**目标**：用干净、透明的 TypeScript 跑通后端、数据库、流式接口、CLI/SDK、实时环境探测与原生 Agent Loop。

- [x] Hono HTTP 后端 + `POST /api/tasks/stream` 真实 SSE 流式接口 + 零构建实时调试台
- [x] SQLite（WAL 模式 + 外键约束）+ 幂等 SQL 迁移器 + 4 张核心表 + FTS5 检索触发器
- [x] 实时环境探测器（`codex` / `agy` / `claude` / `git` / `playwright` / `GEMINI_API_KEY`）与引擎路由建议
- [x] 原生 `while` 循环 Agent 内核（带 `maxSteps` 熔断、Zod 工具参数校验与异常恢复）
- [x] `MockProvider`（零成本本地调试）+ 原生 `GeminiProvider`（支持 Function Calling）
- [x] 零依赖 TypeScript SDK（`PersonalAgentClient`）与 CLI（`probe` / `run` / `sessions` / `notes` / `serve`）
- [x] 全套自动化测试与 GitHub Actions CI

---

## Phase 2：进入真实日常工作流（真干活、真提交、找差距）

**目标**：停止停留在 Demo 场景，让底座真正承接你的日常研发与协作需求，用真实任务暴露调度和上下文短板。

- [ ] **个人私有知识库升级**
  - 支持将本地 Markdown 文档、历史 TRD、项目规范自动导入并分块索引
  - 增加召回来源引用（知道答案来自哪份笔记/哪段代码）
- [ ] **结构化研发交付流水线（不靠每次手写长 Prompt）**
  - Stage 1：`需求澄清 & 知识库/代码仓上下文收集`
  - Stage 2：`生成结构化 TRD`（范围、接口契约、数据变更、验收标准）并落盘
  - Stage 3：`智能派发编码引擎`（根据本机 Probe 结果自动调用 `codex` CLI 或 `agy` CLI 改前后端代码）
  - Stage 4：`自动验证`（跑 `typecheck` / `test` / Playwright Web CLI 端到端验证）
  - Stage 5：`人工审阅与交付`（输出 Diff 摘要、验证结果、一键创建 PR）
- [ ] **多模型扩展与成本分层**
  - 接入更多低成本/快模型（用于路由、摘要、检索重排）与高推理模型（用于 TRD 与复杂架构）
- [ ] **外部协作平台接入**
  - 通过 SDK / Webhook 接通飞书 / 内部协作平台：别人一句话派活，后台自动流转并回传进度卡片

---

## Phase 3：沉淀个人底座、评测体系与前沿实验田

**目标**：把实战中踩坑验证过的经验沉淀成硬核工程方法论与可复制的产品原型。

- [ ] **轻量模型与调度评测架子（`evals/`）**
  - 用 Phase 2 收集的真实高频任务做回归集，横向对比不同模型/小模型的准确率、耗时与成本
- [ ] **前沿理念快速验证区（`experiments/`）**
  - 当行业出现新交互形态（如生成式 UI、新编排协议、小模型路由）时，低成本开实验模块快速验证并反推产品落地
- [ ] **MCP Server 暴露**
  - 将底座沉淀的私有知识库与个人工作流反过来封装成标准 MCP Server，让外部工具（Antigravity / Codex 等）也能直接复用你的私有资产
- [ ] **向多用户 / 独立产品演进**
  - 当单点场景跑透后，无缝从 SQLite 切换至 PostgreSQL，补充账号鉴权与独立前端产品界面
