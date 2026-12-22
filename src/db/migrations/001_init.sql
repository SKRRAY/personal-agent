-- =============================================================================
-- Phase 1 初始化数据库表结构（SQLite）
--
-- 你可能会问：“表建在哪里？我需要自己手工跑 SQL 吗？”
-- 答案：不需要！每次启动服务（pnpm dev）或执行 CLI（pnpm cli）时，
-- `src/runtime.ts` 会自动调用 `runMigrations(db)` 按顺序执行本目录下的 `.sql` 文件，
-- 并把已执行的文件名记在 `schema_migrations` 表里，保证只执行一次、不会重复建表报错。
-- =============================================================================

-- 1. 会话表（sessions）
-- 每次开启一个新对话/新任务线程就会在这里生成一行记录。
-- channel 字段标记请求来源（cli / web / http / sdk / 未来飞书等），方便多端统一管理。
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'cli',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 2. 消息记录表（messages）
-- 保存每一轮完整的对话上下文，包括：
--   - user：你发出的原始指令
--   - assistant：模型的回复（以及模型决定调用了哪些工具 `tool_calls_json`）
--   - tool：本地工具执行后的真实返回结果（通过 `tool_call_id` 与模型请求对应）
-- 外键 `ON DELETE CASCADE`：删除某个 session 时，该会话下的消息会自动级联清理，不留孤儿数据。
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('system', 'user', 'assistant', 'tool')),
  content TEXT NOT NULL,
  tool_name TEXT,
  tool_call_id TEXT,
  tool_calls_json TEXT,
  model TEXT,
  created_at TEXT NOT NULL
);

-- 复合索引：查询某个会话的按时间排序消息时，直接走索引，避免全表扫描。
CREATE INDEX IF NOT EXISTS idx_messages_session_created
  ON messages(session_id, created_at);

-- 3. 任务执行审计表（task_runs）
-- 记录每一次 Agent 运行的元信息：用了哪个引擎/模型、跑了几步、成功还是触发了 max_steps 熔断、耗时多少毫秒。
-- 以后你要复盘“我的 Agent 调度哪里差、哪个任务最慢”，数据源就是这张表。
CREATE TABLE IF NOT EXISTS task_runs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  query TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'max_steps')),
  steps INTEGER NOT NULL DEFAULT 0,
  final_answer TEXT,
  error_message TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  duration_ms INTEGER
);

CREATE INDEX IF NOT EXISTS idx_task_runs_session
  ON task_runs(session_id, started_at DESC);

-- 4. 个人知识库笔记表（memory_notes）
-- 用来沉淀你的个人规范、技术偏好、项目上下文、历史 TRD 片段等长期记忆。
CREATE TABLE IF NOT EXISTS memory_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 5. 全文检索虚拟表（memory_notes_fts）
-- SQLite 原生内置 FTS5 检索引擎，不需要额外安装 Elasticsearch / 向量数据库即可做高效全文检索。
-- `content='memory_notes'` 表示它只是索引视图，不重复存原文，节省空间。
CREATE VIRTUAL TABLE IF NOT EXISTS memory_notes_fts USING fts5(
  title,
  content,
  tags,
  content='memory_notes',
  content_rowid='id',
  tokenize='unicode61'
);

-- 以下 3 个触发器（Trigger）保证：无论谁往 `memory_notes` 插入、修改、删除数据，
-- SQLite 都会自动同步更新 `memory_notes_fts` 索引，业务代码完全不需要操心索引不一致的问题。
CREATE TRIGGER IF NOT EXISTS memory_notes_ai AFTER INSERT ON memory_notes BEGIN
  INSERT INTO memory_notes_fts(rowid, title, content, tags)
  VALUES (new.id, new.title, new.content, new.tags);
END;

CREATE TRIGGER IF NOT EXISTS memory_notes_ad AFTER DELETE ON memory_notes BEGIN
  INSERT INTO memory_notes_fts(memory_notes_fts, rowid, title, content, tags)
  VALUES ('delete', old.id, old.title, old.content, old.tags);
END;

CREATE TRIGGER IF NOT EXISTS memory_notes_au AFTER UPDATE ON memory_notes BEGIN
  INSERT INTO memory_notes_fts(memory_notes_fts, rowid, title, content, tags)
  VALUES ('delete', old.id, old.title, old.content, old.tags);
  INSERT INTO memory_notes_fts(rowid, title, content, tags)
  VALUES (new.id, new.title, new.content, new.tags);
END;
