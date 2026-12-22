#!/usr/bin/env node
import { runAgentStream } from '../core/loop.js';
import { probeEnvironment } from '../probe/environment.js';
import { createRuntime } from '../runtime.js';
import { startServer } from '../server/start.js';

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

async function cmdProbe(): Promise<void> {
  const report = await probeEnvironment();
  console.log(`\nEnvironment Probe (${report.platform}, Node ${report.nodeVersion})\n`);
  console.log('CLI Engines:');
  for (const engine of report.cliEngines) {
    const status = engine.available ? 'READY' : 'MISSING';
    const detail = engine.available
      ? `${engine.version ?? 'installed'} (${engine.path})`
      : engine.role;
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

async function cmdRun(args: string[]): Promise<void> {
  let sessionId: string | undefined;
  const queryParts: string[] = [];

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

async function main(): Promise<void> {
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

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
