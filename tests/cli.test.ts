import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

function createTempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-agent-cli-'));
  tempDirs.push(dir);
  return path.join(dir, 'cli.db');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Personal Agent CLI', () => {
  it('runs probe, notes add/search, and run commands cleanly', async () => {
    const dbPath = createTempDbPath();
    const env = {
      ...process.env,
      DATABASE_PATH: dbPath,
      LLM_PROVIDER: 'mock',
    };

    const probeOut = await execFileAsync(
      'pnpm',
      ['cli', 'probe'],
      { env, timeout: 15_000 },
    );
    expect(probeOut.stdout).toContain('Codex CLI');
    expect(probeOut.stdout).toContain('Antigravity CLI');
    expect(probeOut.stdout).toContain('Gemini API');

    const addOut = await execFileAsync(
      'pnpm',
      ['cli', 'notes', 'add', 'My Rule', '优先复用已有接口'],
      { env, timeout: 15_000 },
    );
    expect(addOut.stdout).toContain('Saved note #1');

    const runOut = await execFileAsync(
      'pnpm',
      ['cli', 'run', '搜索笔记 已有接口'],
      { env, timeout: 15_000 },
    );
    expect(runOut.stdout).toContain('[tool_call] search_notes');
    expect(runOut.stdout).toContain('优先复用已有接口');
    expect(runOut.stdout).toContain('[done status=completed');
  });
});
