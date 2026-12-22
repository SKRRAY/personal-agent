import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { AgentRepository } from '../db/repositories.js';
import { probeEnvironment } from '../probe/environment.js';
import { runCliEngine } from '../providers/cli-runner.js';
import { ToolRegistry } from './registry.js';

/**
 * 路径安全守卫（防路径穿越攻击 Path Traversal）。
 *
 * 如果模型或用户输入 `../../../etc/passwd`，`path.resolve` 会把它归一化成真实绝对路径，
 * 我们严格校验归一化后的路径必须以 `workspaceRoot + 分隔符` 开头，否则直接拒绝访问。
 */
function resolveSafePath(workspaceRoot: string, relativePath: string): string {
  const root = path.resolve(workspaceRoot);
  const resolved = path.resolve(root, relativePath);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error(`Path escapes workspace root: ${relativePath}`);
  }
  return resolved;
}

/**
 * 注册 Phase 1 的 6 个内置核心工具（未来新增自定义工具直接照着这个格式 `registry.register(...)` 即可）：
 * 1. probe_environment    - 实时检测本机 CLI 引擎（codex/agy/claude/git/playwright）与 API Key
 * 2. save_note            - 写入个人 SQLite 知识库（自动同步 FTS5 索引）
 * 3. search_notes         - 检索个人知识库（中英文混合搜索）
 * 4. list_workspace_files - 安全查看目标代码仓目录（自动过滤 node_modules 和 .git）
 * 5. read_workspace_file  - 安全读取代码仓文件内容（默认最多读 8KB，防止撑爆模型上下文）
 * 6. dispatch_cli_engine  - 受控调度本机 `codex` / `agy` CLI（先探测是否安装，默认 `dryRun: true` 先预览命令再执行）
 */
export function createDefaultToolRegistry(repo: AgentRepository): ToolRegistry {
  const registry = new ToolRegistry();

  registry.register({
    name: 'probe_environment',
    description:
      'Inspect the current machine in real time to detect installed CLI engines (codex, agy, claude, git, playwright) and configured LLM API keys.',
    inputSchema: z.object({}),
    jsonSchema: {
      type: 'object',
      properties: {},
    },
    execute: async () => {
      return probeEnvironment();
    },
  });

  registry.register({
    name: 'save_note',
    description:
      'Save a piece of knowledge, engineering convention, preference, or TRD snippet into the personal SQLite knowledge base.',
    inputSchema: z.object({
      title: z.string().min(1).max(200),
      content: z.string().min(1),
      tags: z.array(z.string()).optional().default([]),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short title for the note' },
        content: { type: 'string', description: 'Main body of the note' },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional categorization tags',
        },
      },
      required: ['title', 'content'],
    },
    execute: (args) => {
      return repo.saveNote({
        title: args.title,
        content: args.content,
        tags: args.tags,
        source: 'agent',
      });
    },
  });

  registry.register({
    name: 'search_notes',
    description:
      'Search the personal SQLite knowledge base by keyword or phrase.',
    inputSchema: z.object({
      query: z.string().min(1),
      limit: z.number().int().min(1).max(20).optional().default(5),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keyword or phrase to search' },
        limit: { type: 'number', description: 'Maximum results to return' },
      },
      required: ['query'],
    },
    execute: (args) => {
      const matches = repo.searchNotes(args.query, args.limit);
      return { count: matches.length, notes: matches };
    },
  });

  registry.register({
    name: 'list_workspace_files',
    description:
      'List files and directories inside the configured workspace root (safe, read-only).',
    inputSchema: z.object({
      dir: z.string().optional().default('.'),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        dir: {
          type: 'string',
          description: 'Relative path inside the workspace root (default ".")',
        },
      },
    },
    execute: async (args, ctx) => {
      const targetDir = resolveSafePath(ctx.workspaceRoot, args.dir);
      const entries = await fs.readdir(targetDir, { withFileTypes: true });
      const filtered = entries
        .filter((e) => e.name !== 'node_modules' && e.name !== '.git')
        .map((e) => ({
          name: e.name,
          type: e.isDirectory() ? 'directory' : 'file',
        }))
        .sort((a, b) => a.name.localeCompare(b.name));

      return { dir: args.dir, entries: filtered };
    },
  });

  registry.register({
    name: 'read_workspace_file',
    description:
      'Read a UTF-8 text file inside the configured workspace root (truncated to maxBytes for safety).',
    inputSchema: z.object({
      filePath: z.string().min(1),
      maxBytes: z.number().int().min(100).max(32_000).optional().default(8_000),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        filePath: {
          type: 'string',
          description: 'Relative path to the file inside the workspace root',
        },
        maxBytes: {
          type: 'number',
          description: 'Maximum bytes to read (default 8000)',
        },
      },
      required: ['filePath'],
    },
    execute: async (args, ctx) => {
      const target = resolveSafePath(ctx.workspaceRoot, args.filePath);
      const raw = await fs.readFile(target, 'utf8');
      const truncated = raw.length > args.maxBytes;
      return {
        filePath: args.filePath,
        truncated,
        content: truncated ? raw.slice(0, args.maxBytes) : raw,
      };
    },
  });

  registry.register({
    name: 'dispatch_cli_engine',
    description:
      'Dispatch a command to a local coding CLI engine (codex or agy). Checks availability first and supports dryRun preview mode.',
    inputSchema: z.object({
      engine: z.enum(['codex', 'agy']),
      args: z.array(z.string()).min(1),
      dryRun: z.boolean().optional().default(true),
      timeoutMs: z.number().int().min(1000).max(300_000).optional().default(60_000),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        engine: {
          type: 'string',
          enum: ['codex', 'agy'],
          description: 'Target local CLI engine',
        },
        args: {
          type: 'array',
          items: { type: 'string' },
          description: 'Arguments passed directly to the CLI binary (no shell)',
        },
        dryRun: {
          type: 'boolean',
          description:
            'If true, only verifies engine availability and previews the command without running it',
        },
        timeoutMs: {
          type: 'number',
          description: 'Execution timeout in milliseconds',
        },
      },
      required: ['engine', 'args'],
    },
    execute: async (args, ctx) => {
      // 派发前先实时体检：确认目标 CLI 真在本机 PATH 上
      const report = await probeEnvironment();
      const target = report.cliEngines.find((e) => e.binary === args.engine);
      if (!target?.available) {
        return {
          dispatched: false,
          reason: `CLI engine "${args.engine}" is not installed or not on PATH in this environment.`,
        };
      }

      // 默认 dryRun=true：Phase 1 安全设计，防止模型未经确认直接大改你的代码仓
      if (args.dryRun) {
        return {
          dispatched: false,
          dryRun: true,
          engine: args.engine,
          resolvedPath: target.path,
          version: target.version,
          commandPreview: [args.engine, ...args.args].join(' '),
        };
      }

      const result = await runCliEngine({
        binary: args.engine,
        args: args.args,
        cwd: ctx.workspaceRoot,
        timeoutMs: args.timeoutMs,
      });

      return {
        dispatched: true,
        ...result,
      };
    },
  });

  return registry;
}
