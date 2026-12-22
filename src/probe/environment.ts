import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface CliEngineStatus {
  name: string;
  binary: string;
  available: boolean;
  version: string | null;
  path: string | null;
  role: string;
}

export interface ApiProviderStatus {
  name: string;
  envVar: string;
  configured: boolean;
  role: string;
}

export interface EngineRecommendations {
  chat: string;
  planning: string;
  coding: string;
  e2eVerification: string;
}

export interface EnvironmentProbeReport {
  checkedAt: string;
  platform: NodeJS.Platform;
  nodeVersion: string;
  cwd: string;
  cliEngines: CliEngineStatus[];
  apiProviders: ApiProviderStatus[];
  recommendations: EngineRecommendations;
}

async function resolveBinaryPath(binary: string): Promise<string | null> {
  const locator = process.platform === 'win32' ? 'where' : 'which';
  try {
    const { stdout } = await execFileAsync(locator, [binary], { timeout: 2500 });
    const firstLine = stdout.trim().split(/\r?\n/)[0]?.trim();
    return firstLine || null;
  } catch {
    return null;
  }
}

async function detectVersion(
  binary: string,
  args: string[] = ['--version'],
): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(binary, args, {
      timeout: 3000,
    });
    const output = (stdout || stderr).trim();
    return output.split(/\r?\n/)[0]?.slice(0, 120) || null;
  } catch {
    return null;
  }
}

async function probeBinary(
  name: string,
  binary: string,
  role: string,
  versionArgs: string[] = ['--version'],
): Promise<CliEngineStatus> {
  const resolvedPath = await resolveBinaryPath(binary);
  if (!resolvedPath) {
    return {
      name,
      binary,
      available: false,
      version: null,
      path: null,
      role,
    };
  }

  const version = await detectVersion(binary, versionArgs);
  return {
    name,
    binary,
    available: true,
    version,
    path: resolvedPath,
    role,
  };
}

/**
 * Real-time capability detector:
 * Inspects which local Agent CLIs (Codex, Antigravity/AGY, Claude Code, Browser/E2E)
 * and cloud API keys (Gemini, OpenAI, Anthropic) are ready right now on this machine.
 */
export async function probeEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): Promise<EnvironmentProbeReport> {
  const cliChecks = await Promise.all([
    probeBinary('Codex CLI', 'codex', 'Local autonomous coding & CLI execution'),
    probeBinary('Antigravity CLI', 'agy', 'Antigravity multi-step engineering agent'),
    probeBinary('Claude Code CLI', 'claude', 'Optional Anthropic coding agent CLI'),
    probeBinary('Git', 'git', 'Repository inspection, diffing, and PR workflow'),
    probeBinary('Playwright CLI', 'playwright', 'Web / E2E browser verification'),
  ]);

  const apiProviders: ApiProviderStatus[] = [
    {
      name: 'Gemini API',
      envVar: 'GEMINI_API_KEY',
      configured: Boolean(env.GEMINI_API_KEY?.trim()),
      role: 'Primary cloud LLM for planning, TRD generation, and tool routing',
    },
    {
      name: 'OpenAI API',
      envVar: 'OPENAI_API_KEY',
      configured: Boolean(env.OPENAI_API_KEY?.trim()),
      role: 'Optional cloud LLM & Codex backing API',
    },
    {
      name: 'Anthropic API',
      envVar: 'ANTHROPIC_API_KEY',
      configured: Boolean(env.ANTHROPIC_API_KEY?.trim()),
      role: 'Optional Claude API provider',
    },
  ];

  const hasCli = (binary: string) =>
    cliChecks.some((engine) => engine.binary === binary && engine.available);
  const hasApi = (envVar: string) =>
    apiProviders.some((p) => p.envVar === envVar && p.configured);

  const recommendations: EngineRecommendations = {
    chat: hasApi('GEMINI_API_KEY')
      ? 'gemini-api'
      : hasApi('OPENAI_API_KEY')
        ? 'openai-api'
        : hasApi('ANTHROPIC_API_KEY')
          ? 'anthropic-api'
          : 'mock (set GEMINI_API_KEY to enable live LLM)',
    planning: hasApi('GEMINI_API_KEY')
      ? 'gemini-api (TRD & orchestration)'
      : hasCli('agy')
        ? 'agy-cli'
        : 'mock (set GEMINI_API_KEY for live TRD planning)',
    coding: hasCli('codex')
      ? 'codex-cli'
      : hasCli('agy')
        ? 'agy-cli'
        : hasCli('claude')
          ? 'claude-cli'
          : 'none detected (install codex or agy CLI)',
    e2eVerification: hasCli('playwright')
      ? 'playwright-cli'
      : hasCli('codex')
        ? 'codex-cli (with browser/test runner)'
        : 'none detected (install playwright or configure Web CLI)',
  };

  return {
    checkedAt: new Date().toISOString(),
    platform: process.platform,
    nodeVersion: process.version,
    cwd: process.cwd(),
    cliEngines: cliChecks,
    apiProviders,
    recommendations,
  };
}
