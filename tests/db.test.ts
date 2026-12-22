import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { AgentRepository } from '../src/db/repositories.js';

const tempDirs: string[] = [];

function createTempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-agent-db-'));
  tempDirs.push(dir);
  return path.join(dir, 'agent.db');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('SQLite Database & Migrations', () => {
  it('enables WAL mode, foreign keys, and runs migrations idempotently', () => {
    const dbPath = createTempDbPath();
    const db = openDatabase(dbPath);
    try {
      const mode = db.pragma('journal_mode', { simple: true });
      expect(String(mode).toLowerCase()).toBe('wal');

      const fk = db.pragma('foreign_keys', { simple: true });
      expect(fk).toBe(1);

      const first = runMigrations(db);
      expect(first.applied).toEqual(['001_init.sql', '002_trace_spans.sql']);
      expect(first.skipped).toHaveLength(0);

      const second = runMigrations(db);
      expect(second.applied).toHaveLength(0);
      expect(second.skipped).toEqual(['001_init.sql', '002_trace_spans.sql']);
    } finally {
      db.close();
    }
  });

  it('persists sessions, messages, task runs, and supports English + Chinese hybrid search', () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repo = new AgentRepository(db);

      const session = repo.createSession({
        title: 'First engineering task',
        channel: 'cli',
      });
      expect(repo.getSession(session.id)?.title).toBe('First engineering task');

      repo.addMessage({
        sessionId: session.id,
        role: 'user',
        content: '帮我查一下规范',
      });
      repo.addMessage({
        sessionId: session.id,
        role: 'assistant',
        content: '正在查询知识库',
        model: 'gemini-2.5-flash',
      });

      const messages = repo.listMessages(session.id);
      expect(messages).toHaveLength(2);
      expect(messages[0]?.role).toBe('user');
      expect(messages[1]?.role).toBe('assistant');

      const run = repo.createTaskRun({
        sessionId: session.id,
        query: '帮我查一下规范',
        provider: 'mock',
        model: 'mock-router-v1',
      });
      repo.finishTaskRun({
        id: run.id,
        status: 'completed',
        steps: 2,
        finalAnswer: 'Done',
        startedAtMs: Date.now() - 20,
      });

      const runs = repo.listTaskRuns(5);
      expect(runs[0]?.status).toBe('completed');
      expect(runs[0]?.steps).toBe(2);

      repo.saveNote({
        title: 'Frontend Stack Standard',
        content: '前端项目统一采用 TypeScript、pnpm 和 Hono 做全栈接口',
        tags: ['frontend', 'standard'],
      });
      repo.saveNote({
        title: 'Deployment Checklist',
        content: 'Use SQLite WAL mode with daily backup scripts.',
        tags: ['ops'],
      });

      const enMatches = repo.searchNotes('SQLite WAL');
      expect(enMatches).toHaveLength(1);
      expect(enMatches[0]?.title).toBe('Deployment Checklist');

      const zhMatches = repo.searchNotes('全栈接口');
      expect(zhMatches).toHaveLength(1);
      expect(zhMatches[0]?.title).toBe('Frontend Stack Standard');
    } finally {
      db.close();
    }
  });
});
