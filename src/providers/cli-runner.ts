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
 * Safe subprocess dispatcher for delegating heavy engineering work to local Agent CLIs
 * (e.g. Codex CLI or Antigravity CLI) without shell-injection risks (shell: false).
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
