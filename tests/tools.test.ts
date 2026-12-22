import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { AgentRepository } from '../src/db/repositories.js';
import { createDefaultToolRegistry } from '../src/tools/builtin.js';

describe('Built-in Tools Safety & Execution', () => {
  it('blocks path traversal outside workspaceRoot', async () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const registry = createDefaultToolRegistry(new AgentRepository(db));
      const workspaceRoot = path.resolve('.');

      const res = await registry.execute(
        'read_workspace_file',
        { filePath: '../../../etc/passwd' },
        { workspaceRoot },
      );

      expect(res.ok).toBe(false);
      expect(res.output).toContain('escapes workspace root');
    } finally {
      db.close();
    }
  });

  it('reads package.json safely inside workspaceRoot and handles missing CLI engines gracefully', async () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const registry = createDefaultToolRegistry(new AgentRepository(db));
      const workspaceRoot = path.resolve('.');

      const fileRes = await registry.execute(
        'read_workspace_file',
        { filePath: 'package.json', maxBytes: 500 },
        { workspaceRoot },
      );
      expect(fileRes.ok).toBe(true);
      expect(fileRes.output).toContain('personal-agent');

      const cliRes = await registry.execute(
        'dispatch_cli_engine',
        { engine: 'codex', args: ['--version'], dryRun: true },
        { workspaceRoot },
      );
      expect(cliRes.ok).toBe(true);
      const parsed = JSON.parse(cliRes.output) as {
        dispatched: boolean;
        dryRun?: boolean;
        reason?: string;
      };
      expect(parsed.dispatched).toBe(false);
      expect(Boolean(parsed.dryRun || parsed.reason)).toBe(true);
    } finally {
      db.close();
    }
  });
});
