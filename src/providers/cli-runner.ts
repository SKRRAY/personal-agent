import { spawn } from 'node:child_process';

export interface CliDispatchOptions {
  binary: 'codex' | 'agy';
  args: string[];
  cwd?: string;
  timeoutMs?: number;
  onStdoutLine?: (line: string) => void;
  onStderrLine?: (line: string) => void;
}

export interface CliDispatchResult {
  binary: string;
  args: string[];
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

/**
 * 本机 CLI 引擎安全调度器（用于把编码/仓库操作派发给本机的 `codex` 或 `agy` CLI）。
 *
 * 【后端调用外部命令的 3 条铁律】
 * 1. 必须 `shell: false` + 参数数组传参：绝不把用户输入拼成字符串交给 bash 执行，彻底防止命令注入（如 `; rm -rf /`）；
 * 2. 必须加超时熔断（`timeoutMs`）：防止子进程卡住等待交互输入，把整个后端拖死；
 * 3. 逐行回调 `onStdoutLine`：预留给 Phase 2，用来把 Codex/AGY 的实时执行日志通过 SSE 转发到前端或协作平台。
 */
export function runCliEngine(
  options: CliDispatchOptions,
): Promise<CliDispatchResult> {
  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs ?? 120_000;

  return new Promise((resolve, reject) => {
    const child = spawn(options.binary, options.args, {
      cwd: options.cwd ?? process.cwd(),
      shell: false,
      env: process.env,
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stdout += text;
      if (options.onStdoutLine) {
        for (const line of text.split(/\r?\n/)) {
          if (line.length > 0) options.onStdoutLine(line);
        }
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stderr += text;
      if (options.onStderrLine) {
        for (const line of text.split(/\r?\n/)) {
          if (line.length > 0) options.onStderrLine(line);
        }
      }
    });

    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });

    child.on('close', (exitCode) => {
      clearTimeout(timer);
      resolve({
        binary: options.binary,
        args: options.args,
        exitCode,
        stdout,
        stderr,
        durationMs: Date.now() - startedAt,
        timedOut,
      });
    });
  });
}
