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
 * Data access layer encapsulating all SQL queries.
 * Keeping SQL inside repositories means business logic (Agent Loop / HTTP routes)
 * never couples directly to SQLite syntax.
 */
export class AgentRepository {
  constructor(private readonly db: SqliteDatabase) {}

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

  getSession(id: string): SessionRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, title, channel, created_at AS createdAt, updated_at AS updatedAt
         FROM sessions WHERE id = ?`,
      )
      .get(id) as SessionRecord | undefined;
    return row ?? null;
  }

  touchSession(id: string): void {
    this.db
      .prepare('UPDATE sessions SET updated_at = ? WHERE id = ?')
      .run(new Date().toISOString(), id);
  }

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

  listMessages(sessionId: string, limit = 50): MessageRecord[] {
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

  getNote(id: number): MemoryNoteRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, title, content, tags, source, created_at AS createdAt, updated_at AS updatedAt
         FROM memory_notes WHERE id = ?`,
      )
      .get(id) as MemoryNoteRecord | undefined;
    return row ?? null;
  }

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
   * Hybrid SQLite search:
   * 1. Runs FTS5 full-text search first (fast token ranking for English & space-delimited terms).
   * 2. Merges LIKE substring matches so unspaced Chinese phrases always match reliably.
   */
  searchNotes(query: string, limit = 10): MemoryNoteRecord[] {
    const trimmed = query.trim();
    if (!trimmed) {
      return this.listNotes(limit);
    }

    const byId = new Map<number, MemoryNoteRecord>();

    // Sanitize for FTS5 MATCH by quoting whitespace-separated terms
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
        // Fall through to LIKE matching if FTS5 query syntax rejects unusual punctuation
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
}
