import crypto from 'node:crypto';
import type { SqliteDatabase } from './client.js';

export interface SessionRecord {
  id: string;
  title: string;
  channel: string;
  createdAt: string;
  updatedAt: string;
}

export interface MessageRecord {
  id: string;
  sessionId: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolName: string | null;
  toolCallId: string | null;
  toolCallsJson: string | null;
  model: string | null;
  createdAt: string;
}

export interface TaskRunRecord {
  id: string;
  sessionId: string;
  query: string;
  provider: string;
  model: string;
  status: 'running' | 'completed' | 'failed' | 'max_steps';
  steps: number;
  finalAnswer: string | null;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
}

export interface MemoryNoteRecord {
  id: number;
  title: string;
  content: string;
  tags: string;
  source: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * 单个执行节点（Span）的持久化记录，对应 SQLite `trace_spans` 表。
 * 支撑前端渲染耗时瀑布图与点击节点查看完整输入/输出。
 */
export interface TraceSpanRecord {
  id: string;
  runId: string;
  sessionId: string;
  step: number;
  kind: 'llm' | 'tool' | 'cli';
  name: string;
  status: 'ok' | 'error';
  startedAt: string;
  endedAt: string;
  durationMs: number;
  inputJson: string;
  outputJson: string;
  promptTokens: number | null;
  completionTokens: number | null;
  errorMessage: string | null;
}

/**
 * 数据访问层（Repository Pattern）。
 *
 * 【为什么不直接在 HTTP 路由或 Agent Loop 里写 SQL？】
 * 1. 职责清晰：所有 SQL 语句集中在这一层，上层业务只调用语义化方法（如 `repo.saveNote(...)`）。
 * 2. 方便未来换数据库：如果以后业务做大要从 SQLite 切换到 PostgreSQL，只需要重写这个文件里的 SQL，
 *    Agent Loop、HTTP 接口、CLI、SDK 一行代码都不用改。
 * 3. 安全防注入：所有查询参数全部使用 `?` 或 `@字段名` 占位符绑定，绝不手拼字符串，彻底杜绝 SQL 注入。
 */
export class AgentRepository {
  constructor(private readonly db: SqliteDatabase) {}

  /** 创建一个新的会话线程 */
  createSession(input: {
    id?: string;
    title: string;
    channel?: string;
  }): SessionRecord {
    const now = new Date().toISOString();
    const record: SessionRecord = {
      id: input.id ?? `sess_${crypto.randomUUID().slice(0, 12)}`,
      title: input.title.trim().slice(0, 120) || 'Untitled session',
      channel: input.channel ?? 'cli',
      createdAt: now,
      updatedAt: now,
    };

    this.db
      .prepare(
        `INSERT INTO sessions (id, title, channel, created_at, updated_at)
         VALUES (@id, @title, @channel, @createdAt, @updatedAt)`,
      )
      .run(record);

    return record;
  }

  /** 按 ID 查询单个会话（不存在返回 null） */
  getSession(id: string): SessionRecord | null {
    // 数据库列名习惯下划线（created_at），通过 SQL `AS` 映射成 TS 习惯的驼峰（createdAt）
    const row = this.db
      .prepare(
        `SELECT id, title, channel, created_at AS createdAt, updated_at AS updatedAt
         FROM sessions WHERE id = ?`,
      )
      .get(id) as SessionRecord | undefined;
    return row ?? null;
  }

  /** 刷新会话的最后活跃时间，保证最近聊过的会话排在列表最前面 */
  touchSession(id: string): void {
    this.db
      .prepare('UPDATE sessions SET updated_at = ? WHERE id = ?')
      .run(new Date().toISOString(), id);
  }

  /** 获取最近活跃的会话列表 */
  listSessions(limit = 20): SessionRecord[] {
    return this.db
      .prepare(
        `SELECT id, title, channel, created_at AS createdAt, updated_at AS updatedAt
         FROM sessions
         ORDER BY updated_at DESC
         LIMIT ?`,
      )
      .all(limit) as SessionRecord[];
  }

  /** 往指定会话写入一条消息（user / assistant / tool），并顺便刷新会话活跃时间 */
  addMessage(input: {
    sessionId: string;
    role: MessageRecord['role'];
    content: string;
    toolName?: string | null;
    toolCallId?: string | null;
    toolCallsJson?: string | null;
    model?: string | null;
  }): MessageRecord {
    const now = new Date().toISOString();
    const record: MessageRecord = {
      id: `msg_${crypto.randomUUID().slice(0, 12)}`,
      sessionId: input.sessionId,
      role: input.role,
      content: input.content,
      toolName: input.toolName ?? null,
      toolCallId: input.toolCallId ?? null,
      toolCallsJson: input.toolCallsJson ?? null,
      model: input.model ?? null,
      createdAt: now,
    };

    this.db
      .prepare(
        `INSERT INTO messages (
           id, session_id, role, content, tool_name, tool_call_id, tool_calls_json, model, created_at
         ) VALUES (
           @id, @sessionId, @role, @content, @toolName, @toolCallId, @toolCallsJson, @model, @createdAt
         )`,
      )
      .run(record);

    this.touchSession(input.sessionId);
    return record;
  }

  /** 按时间顺序加载某个会话的历史消息（供 Agent Loop 组装给大模型的上下文） */
  listMessages(sessionId: string, limit = 50): MessageRecord[] {
    // 加上 `rowid ASC` 兜底：如果同一毫秒内写入了两条消息（例如 assistant 和 tool），仍能严格保持写入顺序
    return this.db
      .prepare(
        `SELECT
           id,
           session_id AS sessionId,
           role,
           content,
           tool_name AS toolName,
           tool_call_id AS toolCallId,
           tool_calls_json AS toolCallsJson,
           model,
           created_at AS createdAt
         FROM messages
         WHERE session_id = ?
         ORDER BY created_at ASC, rowid ASC
         LIMIT ?`,
      )
      .all(sessionId, limit) as MessageRecord[];
  }

  /** 开始一次 Agent 任务执行时，先写入一条 status='running' 的审计记录 */
  createTaskRun(input: {
    sessionId: string;
    query: string;
    provider: string;
    model: string;
  }): TaskRunRecord {
    const now = new Date().toISOString();
    const record: TaskRunRecord = {
      id: `run_${crypto.randomUUID().slice(0, 12)}`,
      sessionId: input.sessionId,
      query: input.query,
      provider: input.provider,
      model: input.model,
      status: 'running',
      steps: 0,
      finalAnswer: null,
      errorMessage: null,
      startedAt: now,
      finishedAt: null,
      durationMs: null,
    };

    this.db
      .prepare(
        `INSERT INTO task_runs (
           id, session_id, query, provider, model, status, steps, final_answer, error_message, started_at, finished_at, duration_ms
         ) VALUES (
           @id, @sessionId, @query, @provider, @model, @status, @steps, @finalAnswer, @errorMessage, @startedAt, @finishedAt, @durationMs
         )`,
      )
      .run(record);

    return record;
  }

  /** 任务结束（成功 / 报错 / 触发 max_steps 熔断）时回填最终状态、步数与总耗时 */
  finishTaskRun(input: {
    id: string;
    status: Exclude<TaskRunRecord['status'], 'running'>;
    steps: number;
    finalAnswer?: string | null;
    errorMessage?: string | null;
    startedAtMs: number;
  }): void {
    const finishedAt = new Date().toISOString();
    const durationMs = Math.max(0, Date.now() - input.startedAtMs);

    this.db
      .prepare(
        `UPDATE task_runs
         SET status = ?, steps = ?, final_answer = ?, error_message = ?, finished_at = ?, duration_ms = ?
         WHERE id = ?`,
      )
      .run(
        input.status,
        input.steps,
        input.finalAnswer ?? null,
        input.errorMessage ?? null,
        finishedAt,
        durationMs,
        input.id,
      );
  }

  /** 获取最近的任务执行记录，方便排查调度效果和耗时 */
  listTaskRuns(limit = 20): TaskRunRecord[] {
    return this.db
      .prepare(
        `SELECT
           id,
           session_id AS sessionId,
           query,
           provider,
           model,
           status,
           steps,
           final_answer AS finalAnswer,
           error_message AS errorMessage,
           started_at AS startedAt,
           finished_at AS finishedAt,
           duration_ms AS durationMs
         FROM task_runs
         ORDER BY started_at DESC
         LIMIT ?`,
      )
      .all(limit) as TaskRunRecord[];
  }

  /** 写入一条个人知识库笔记（数据库触发器会自动同步更新 FTS5 全文检索索引） */
  saveNote(input: {
    title: string;
    content: string;
    tags?: string[];
    source?: string;
  }): MemoryNoteRecord {
    const now = new Date().toISOString();
    const tags = (input.tags ?? [])
      .map((t) => t.trim())
      .filter(Boolean)
      .join(',');
    const source = input.source ?? 'manual';

    const info = this.db
      .prepare(
        `INSERT INTO memory_notes (title, content, tags, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(input.title.trim(), input.content.trim(), tags, source, now, now);

    return this.getNote(Number(info.lastInsertRowid))!;
  }

  /**
   * 按自增主键 ID 查询单条知识库笔记。
   * @param id 笔记 ID
   * @returns 找到返回笔记对象，不存在返回 `null`
   */
  getNote(id: number): MemoryNoteRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, title, content, tags, source, created_at AS createdAt, updated_at AS updatedAt
         FROM memory_notes WHERE id = ?`,
      )
      .get(id) as MemoryNoteRecord | undefined;
    return row ?? null;
  }

  /**
   * 按更新时间倒序列出最近的个人知识库笔记。
   * @param limit 最多返回条数，默认 20
   * @returns 笔记数组
   */
  listNotes(limit = 20): MemoryNoteRecord[] {
    return this.db
      .prepare(
        `SELECT id, title, content, tags, source, created_at AS createdAt, updated_at AS updatedAt
         FROM memory_notes
         ORDER BY updated_at DESC, id DESC
         LIMIT ?`,
      )
      .all(limit) as MemoryNoteRecord[];
  }

  /**
   * 个人知识库混合检索（针对中英文场景专门做的工程处理）：
   * 1. 先查 SQLite FTS5 索引（按 BM25 相关度排序，英文单词和带空格分词命中极快）；
   * 2. 因为 SQLite 内置 unicode61 分词器不会自动切分连续中文长句，
   *    如果结果不够 `limit`，再补充一次 `LIKE %关键词%` 子串检索并按 id 去重合并，
   *    确保零额外依赖的前提下，中英文关键词都能稳定搜出来。
   */
  searchNotes(query: string, limit = 10): MemoryNoteRecord[] {
    const trimmed = query.trim();
    if (!trimmed) {
      return this.listNotes(limit);
    }

    const byId = new Map<number, MemoryNoteRecord>();

    // 给每个词加上双引号转义，防止用户输入 `-`、`*`、`:` 等字符触发 FTS5 语法错误
    const ftsQuery = trimmed
      .split(/\s+/)
      .filter(Boolean)
      .map((term) => `"${term.replace(/"/g, '""')}"`)
      .join(' OR ');

    if (ftsQuery) {
      try {
        const ftsRows = this.db
          .prepare(
            `SELECT n.id, n.title, n.content, n.tags, n.source,
                    n.created_at AS createdAt, n.updated_at AS updatedAt
             FROM memory_notes_fts f
             JOIN memory_notes n ON n.id = f.rowid
             WHERE memory_notes_fts MATCH ?
             ORDER BY bm25(memory_notes_fts)
             LIMIT ?`,
          )
          .all(ftsQuery, limit) as MemoryNoteRecord[];

        for (const row of ftsRows) {
          byId.set(row.id, row);
        }
      } catch {
        // 如果 FTS5 拒绝了某些特殊符号，直接平滑降级到下面的 LIKE 查询，不报错中断
      }
    }

    if (byId.size < limit) {
      const pattern = `%${trimmed}%`;
      const likeRows = this.db
        .prepare(
          `SELECT id, title, content, tags, source,
                  created_at AS createdAt, updated_at AS updatedAt
           FROM memory_notes
           WHERE title LIKE ? OR content LIKE ? OR tags LIKE ?
           ORDER BY updated_at DESC, id DESC
           LIMIT ?`,
        )
        .all(pattern, pattern, pattern, limit) as MemoryNoteRecord[];

      for (const row of likeRows) {
        if (!byId.has(row.id) && byId.size < limit) {
          byId.set(row.id, row);
        }
      }
    }

    return Array.from(byId.values());
  }

  /**
   * 按 ID 查询单次任务执行记录（用于单轮 Trace 详情接口）。
   * @param id task_runs.id
   * @returns 找到返回记录对象，不存在返回 `null`
   */
  getTaskRun(id: string): TaskRunRecord | null {
    const row = this.db
      .prepare(
        `SELECT
           id,
           session_id AS sessionId,
           query,
           provider,
           model,
           status,
           steps,
           final_answer AS finalAnswer,
           error_message AS errorMessage,
           started_at AS startedAt,
           finished_at AS finishedAt,
           duration_ms AS durationMs
         FROM task_runs
         WHERE id = ?`,
      )
      .get(id) as TaskRunRecord | undefined;
    return row ?? null;
  }

  /**
   * 按时间正序拉取指定会话组（sessionId）下所有的单轮任务记录。
   * 支撑前端查看“单个会话组里第 1 轮、第 2 轮、第 3 轮的完整历史痕迹”。
   * @param sessionId 会话 ID
   * @returns 按开始时间升序排列的 TaskRunRecord 数组
   */
  listTaskRunsBySession(sessionId: string): TaskRunRecord[] {
    return this.db
      .prepare(
        `SELECT
           id,
           session_id AS sessionId,
           query,
           provider,
           model,
           status,
           steps,
           final_answer AS finalAnswer,
           error_message AS errorMessage,
           started_at AS startedAt,
           finished_at AS finishedAt,
           duration_ms AS durationMs
         FROM task_runs
         WHERE session_id = ?
         ORDER BY started_at ASC, rowid ASC`,
      )
      .all(sessionId) as TaskRunRecord[];
  }

  /**
   * 写入一条执行节点追踪记录（LLM 推理或工具调用的耗时、状态、完整输入输出）。
   * @param input 节点起止时间、耗时、输入输出对象与可选 Token 统计
   * @returns 已落库的 TraceSpanRecord
   */
  recordSpan(input: {
    runId: string;
    sessionId: string;
    step: number;
    kind: TraceSpanRecord['kind'];
    name: string;
    status: TraceSpanRecord['status'];
    startedAt: string;
    endedAt: string;
    durationMs: number;
    input: unknown;
    output: unknown;
    promptTokens?: number | null;
    completionTokens?: number | null;
    errorMessage?: string | null;
  }): TraceSpanRecord {
    const record: TraceSpanRecord = {
      id: `span_${crypto.randomUUID().slice(0, 12)}`,
      runId: input.runId,
      sessionId: input.sessionId,
      step: input.step,
      kind: input.kind,
      name: input.name,
      status: input.status,
      startedAt: input.startedAt,
      endedAt: input.endedAt,
      durationMs: Math.max(0, Math.round(input.durationMs)),
      inputJson:
        typeof input.input === 'string'
          ? input.input
          : JSON.stringify(input.input, null, 2),
      outputJson:
        typeof input.output === 'string'
          ? input.output
          : JSON.stringify(input.output, null, 2),
      promptTokens: input.promptTokens ?? null,
      completionTokens: input.completionTokens ?? null,
      errorMessage: input.errorMessage ?? null,
    };

    this.db
      .prepare(
        `INSERT INTO trace_spans (
           id, run_id, session_id, step, kind, name, status,
           started_at, ended_at, duration_ms, input_json, output_json,
           prompt_tokens, completion_tokens, error_message
         ) VALUES (
           @id, @runId, @sessionId, @step, @kind, @name, @status,
           @startedAt, @endedAt, @durationMs, @inputJson, @outputJson,
           @promptTokens, @completionTokens, @errorMessage
         )`,
      )
      .run(record);

    return record;
  }

  /**
   * 按执行顺序查询单轮任务（runId）内部的全部节点 Span（用于单轮瀑布图）。
   * @param runId 单轮任务 ID
   * @returns 按步数与插入序排列的 Span 数组
   */
  listSpansByRun(runId: string): TraceSpanRecord[] {
    return this.db
      .prepare(
        `SELECT
           id,
           run_id AS runId,
           session_id AS sessionId,
           step,
           kind,
           name,
           status,
           started_at AS startedAt,
           ended_at AS endedAt,
           duration_ms AS durationMs,
           input_json AS inputJson,
           output_json AS outputJson,
           prompt_tokens AS promptTokens,
           completion_tokens AS completionTokens,
           error_message AS errorMessage
         FROM trace_spans
         WHERE run_id = ?
         ORDER BY step ASC, rowid ASC`,
      )
      .all(runId) as TraceSpanRecord[];
  }

  /**
   * 按时间顺序查询整个会话组（sessionId）下全部轮次的节点 Span。
   * @param sessionId 会话 ID
   * @returns 按发生顺序排列的 Span 数组
   */
  listSpansBySession(sessionId: string): TraceSpanRecord[] {
    return this.db
      .prepare(
        `SELECT
           id,
           run_id AS runId,
           session_id AS sessionId,
           step,
           kind,
           name,
           status,
           started_at AS startedAt,
           ended_at AS endedAt,
           duration_ms AS durationMs,
           input_json AS inputJson,
           output_json AS outputJson,
           prompt_tokens AS promptTokens,
           completion_tokens AS completionTokens,
           error_message AS errorMessage
         FROM trace_spans
         WHERE session_id = ?
         ORDER BY started_at ASC, rowid ASC`,
      )
      .all(sessionId) as TraceSpanRecord[];
  }
}

