-- =============================================================================
-- Migration 002: 节点级执行追踪表（trace_spans）
--
-- 【为什么需要单独建 `trace_spans` 表？】
-- `task_runs` 只记录“整次任务跑了多久、总共几步”；
-- 真正调试 Agent Harness 时，你需要看清 Loop 里**每一个独立节点**：
--   1. 模型决策节点（kind = 'llm'）：第几步、耗时多少毫秒、发给模型的完整上下文、模型做出了什么决策、Token 消耗；
--   2. 工具执行节点（kind = 'tool'）：调了哪个工具、入参是什么、成功还是失败、返回了什么、耗时多少毫秒；
--   3. 外部 CLI 节点（kind = 'cli'）：预留给 Phase 2 调度 Codex / AGY 时的子进程记录。
--
-- 数据模型直接对齐业内 OpenTelemetry（OTel）GenAI Span 规范，
-- 前端可以直接据此画出类似 Google ADK / Langfuse 的耗时瀑布图（Waterfall）。
-- =============================================================================

CREATE TABLE IF NOT EXISTS trace_spans (
  id TEXT PRIMARY KEY,
  -- 所属单轮任务 ID（删 task_run 时自动级联清理）
  run_id TEXT NOT NULL REFERENCES task_runs(id) ON DELETE CASCADE,
  -- 所属会话组 ID（方便一次性查出整个多轮会话组下每一轮的全部执行痕迹）
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  -- 发生在 Agent Loop 的第几轮（1, 2, 3...）
  step INTEGER NOT NULL,
  -- 节点类型：llm（模型推理）/ tool（本地工具调用）/ cli（外部命令行引擎）
  kind TEXT NOT NULL CHECK (kind IN ('llm', 'tool', 'cli')),
  -- 节点名称：模型名（如 gemini-2.5-flash）或工具名（如 probe_environment）
  name TEXT NOT NULL,
  -- 执行状态：ok（成功）/ error（参数校验失败或执行异常）
  status TEXT NOT NULL CHECK (status IN ('ok', 'error')),
  -- 节点开始与结束的 ISO 时间戳，以及精确耗时（毫秒）
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  -- 节点的完整输入 JSON（LLM：systemPrompt + messages + toolNames；Tool：校验前后入参）
  input_json TEXT NOT NULL,
  -- 节点的完整输出 JSON（LLM：思考文本 + toolCalls；Tool：返回结果）
  output_json TEXT NOT NULL,
  -- 可选 Token 统计（仅 llm 节点有值）
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  -- 失败时的错误信息（便于前端高亮标红）
  error_message TEXT
);

-- 按单轮任务快速拉取时间序 Span 列表（支撑单轮 Trace 瀑布图）
CREATE INDEX IF NOT EXISTS idx_trace_spans_run
  ON trace_spans(run_id, step ASC);

-- 按会话组快速拉取多轮 Span 列表（支撑单会话组下全部轮次痕迹回看）
CREATE INDEX IF NOT EXISTS idx_trace_spans_session
  ON trace_spans(session_id, started_at ASC);
