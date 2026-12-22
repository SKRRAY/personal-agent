#!/usr/bin/env node
/**
 * @file src/cli/index.ts
 * @description 命令行入口（CLI）：让你直接在终端里体验和调度整个 Personal Agent 底座。
 *
 * 【为什么 CLI 和 HTTP Server 共享一套内核？】
 * 注意本文件里几乎没有“业务逻辑”，它只负责：
 *   1. 解析命令行参数（`process.argv`）；
 *   2. 调用公共装配函数 `createRuntime()` 拿到数据库/工具/模型；
 *   3. 直接消费 `runAgentStream(...)` 吐出来的事件流并打印到终端。
 * 这样不管从终端跑还是从网页/API 跑，落进的都是同一份 SQLite 数据库，行为 100% 一致。
 */

import { runAgentStream } from '../core/loop.js';
import { probeEnvironment } from '../probe/environment.js';
import { createRuntime } from '../runtime.js';
import { startServer } from '../server/start.js';

/**
 * 打印全部可用 CLI 子命令及使用示例。
 */
function printHelp(): void {
  console.log(`
Personal Agent CLI (Phase 1)

Usage:
  pnpm cli probe                                 Detect local CLI engines (codex, agy, git, playwright) & API keys
  pnpm cli run "<query>" [--session <id>]        Run the native Agent loop with live streaming output
  pnpm cli sessions                              List recent SQLite sessions
  pnpm cli notes list                            List personal knowledge notes
  pnpm cli notes add "<title>" "<content>"       Save a personal knowledge note
  pnpm cli notes search "<query>"                Search personal knowledge notes (FTS5 + substring)
  pnpm cli serve                                 Start the Hono HTTP + SSE server & debug console
  pnpm cli help                                  Show this help message
`);
}

/**
 * 执行 `pnpm cli probe`（或 `pnpm probe`）：
 * 实时探测当前电脑上安装的 CLI 引擎（codex/agy/claude/git/playwright）与 API Key 配置，
 * 并在终端打印清晰的对齐表格和各场景路由建议。
 */
async function cmdProbe(): Promise<void> {
  const report = await probeEnvironment();
  console.log(`\nEnvironment Probe (${report.platform}, Node ${report.nodeVersion})\n`);
  console.log('CLI Engines:');
  for (const engine of report.cliEngines) {
    const status = engine.available ? 'READY' : 'MISSING';
    const detail = engine.available
      ? `${engine.version ?? 'installed'} (${engine.path})`
      : engine.role;
    // padEnd 用于把状态列和引擎名对齐，终端阅读体验更好
    console.log(`  [${status.padEnd(7)}] ${engine.name.padEnd(18)} ${detail}`);
  }

  console.log('\nAPI Providers:');
  for (const provider of report.apiProviders) {
    const status = provider.configured ? 'SET' : 'UNSET';
    console.log(
      `  [${status.padEnd(7)}] ${provider.name.padEnd(18)} ${provider.envVar}`,
    );
  }

  console.log('\nRecommended Routing:');
  console.log(`  chat            -> ${report.recommendations.chat}`);
  console.log(`  planning (TRD)  -> ${report.recommendations.planning}`);
  console.log(`  coding          -> ${report.recommendations.coding}`);
  console.log(`  e2eVerification -> ${report.recommendations.e2eVerification}\n`);
}

/**
 * 执行 `pnpm cli run "<query>" [--session <id>]`：
 * 1. 手动解析可选的 `--session <id>` 参数（支持在终端里基于历史 session 连续多轮对话）；
 * 2. 创建运行时并订阅 `runAgentStream(...)` 异步生成器；
 * 3. 实时把思考、工具调用、工具返回与最终文本流式输出到终端；
 * 4. 用 `try / finally` 确保无论成功还是出错都关闭 SQLite 连接句柄。
 *
 * @param args 子命令 `run` 之后传入的参数数组
 */
async function cmdRun(args: string[]): Promise<void> {
  let sessionId: string | undefined;
  const queryParts: string[] = [];

  // 逐项扫描参数：遇到 `--session` 就把紧跟在后面的值吃掉，其余全部拼成用户 query
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--session' && args[i + 1]) {
      sessionId = args[i + 1];
      i += 1;
    } else {
      queryParts.push(args[i]!);
    }
  }

  const query = queryParts.join(' ').trim();
  if (!query) {
    console.error('Error: please provide a query, e.g. pnpm cli run "帮我检测本机环境"');
    process.exitCode = 1;
    return;
  }

  const runtime = createRuntime();
  try {
    const stream = runAgentStream(
      { query, sessionId, channel: 'cli' },
      {
        repo: runtime.repo,
        provider: runtime.provider,
        tools: runtime.tools,
        workspaceRoot: runtime.config.workspaceRoot,
        defaultMaxSteps: runtime.config.agentMaxSteps,
      },
    );

    // 标记是否已经开始输出流式正文，方便首块前补一个空行、结束后补一个换行
    let streamingAnswer = false;
    for await (const event of stream) {
      if (event.type === 'session') {
        console.log(
          `[session=${event.sessionId} run=${event.runId} provider=${event.provider}/${event.model}]`,
        );
      } else if (event.type === 'thought') {
        console.log(`\n[thought step ${event.step}] ${event.text}`);
      } else if (event.type === 'tool_call') {
        console.log(
          `[tool_call] ${event.name}(${JSON.stringify(event.arguments)})`,
        );
      } else if (event.type === 'tool_result') {
        // 终端预览截断到 240 字符，避免长 JSON 刷屏（完整内容已持久化在 SQLite）
        const preview =
          event.output.length > 240
            ? `${event.output.slice(0, 240)}...`
            : event.output;
        console.log(
          `[tool_result] ${event.name} (${event.ok ? 'ok' : 'error'}): ${preview}`,
        );
      } else if (event.type === 'delta') {
        if (!streamingAnswer) {
          process.stdout.write('\n');
          streamingAnswer = true;
        }
        // 使用 process.stdout.write 而不是 console.log，避免每块都被强行换行
        process.stdout.write(event.text);
      } else if (event.type === 'done') {
        if (streamingAnswer) process.stdout.write('\n');
        console.log(`\n[done status=${event.status} steps=${event.steps}]`);
      } else if (event.type === 'error') {
        console.error(`\n[error] ${event.message}`);
        process.exitCode = 1;
      }
    }
  } finally {
    runtime.close();
  }
}

/**
 * 执行 `pnpm cli sessions`：列出 SQLite 中最近活跃的 20 条会话记录。
 */
function cmdSessions(): void {
  const runtime = createRuntime();
  try {
    const sessions = runtime.repo.listSessions(20);
    if (sessions.length === 0) {
      console.log('No sessions found yet.');
      return;
    }
    for (const s of sessions) {
      console.log(
        `${s.id}  [${s.channel.padEnd(4)}]  ${s.updatedAt}  ${s.title}`,
      );
    }
  } finally {
    runtime.close();
  }
}

/**
 * 执行 `pnpm cli notes <list|add|search>`：直接在命令行管理个人 SQLite 知识库。
 *
 * @param args 子命令 `notes` 之后的参数数组
 */
function cmdNotes(args: string[]): void {
  const sub = args[0] ?? 'list';
  const runtime = createRuntime();
  try {
    if (sub === 'list') {
      const notes = runtime.repo.listNotes(20);
      if (notes.length === 0) {
        console.log('No notes yet.');
        return;
      }
      for (const n of notes) {
        console.log(`#${n.id}  ${n.title}  [${n.tags || 'untagged'}]`);
      }
      return;
    }

    if (sub === 'add') {
      const title = args[1];
      const content = args.slice(2).join(' ');
      if (!title || !content) {
        console.error('Usage: pnpm cli notes add "<title>" "<content>"');
        process.exitCode = 1;
        return;
      }
      const note = runtime.repo.saveNote({ title, content, source: 'cli' });
      console.log(`Saved note #${note.id}: ${note.title}`);
      return;
    }

    if (sub === 'search') {
      const query = args.slice(1).join(' ').trim();
      if (!query) {
        console.error('Usage: pnpm cli notes search "<query>"');
        process.exitCode = 1;
        return;
      }
      const matches = runtime.repo.searchNotes(query, 10);
      if (matches.length === 0) {
        console.log(`No notes matched "${query}".`);
        return;
      }
      for (const n of matches) {
        console.log(`#${n.id}  ${n.title}\n    ${n.content}`);
      }
      return;
    }

    console.error(`Unknown notes subcommand: ${sub}`);
    process.exitCode = 1;
  } finally {
    runtime.close();
  }
}

/**
 * CLI 主分发入口：读取 `process.argv[2]` 并路由到对应的子命令处理函数。
 */
async function main(): Promise<void> {
  // process.argv 前两项分别是 node 可执行文件路径与当前脚本路径，第 3 项开始才是用户传的子命令
  const [, , command, ...rest] = process.argv;

  switch (command) {
    case 'probe':
      await cmdProbe();
      break;
    case 'run':
      await cmdRun(rest);
      break;
    case 'sessions':
      cmdSessions();
      break;
    case 'notes':
      cmdNotes(rest);
      break;
    case 'serve':
      startServer();
      break;
    case 'help':
    case '--help':
    case '-h':
    case undefined:
      printHelp();
      break;
    default:
      console.error(`Unknown command: ${command}`);
      printHelp();
      process.exitCode = 1;
  }
}

// 顶层异常兜底：打印完整报错并以非零状态码退出，方便外部脚本或 CI 感知失败
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
