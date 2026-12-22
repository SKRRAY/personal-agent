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

/**
 * 在操作系统 PATH 中查找可执行文件的位置（macOS/Linux 用 `which`，Windows 用 `where`）。
 * 找不到或超时都安静返回 null，绝不抛异常中断探测。
 *
 * @param binary 可执行程序名，如 `codex`、`agy`、`git`
 * @returns 找到时返回绝对路径（如 `/usr/local/bin/codex`），否则返回 `null`
 */
async function resolveBinaryPath(binary: string): Promise<string | null> {
  const locator = process.platform === 'win32' ? 'where' : 'which';
  try {
    const { stdout } = await execFileAsync(locator, [binary], { timeout: 2500 });
    // Windows 的 `where` 可能返回多行路径，取第一行最优先命中的可执行路径
    const firstLine = stdout.trim().split(/\r?\n/)[0]?.trim();
    return firstLine || null;
  } catch {
    return null;
  }
}

/**
 * 尝试运行 `<binary> --version` 获取第一行版本号，用于确认该 CLI 不仅存在，而且能正常启动。
 *
 * @param binary 可执行程序名
 * @param args 查询版本号的参数数组，默认 `['--version']`
 * @returns 截断至 120 字符的首行版本输出；失败返回 `null`
 */
async function detectVersion(
  binary: string,
  args: string[] = ['--version'],
): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(binary, args, {
      timeout: 3000,
    });
    // 部分 CLI 会把版本号输出到 stderr 而不是 stdout，因此两者兜底合并读取
    const output = (stdout || stderr).trim();
    return output.split(/\r?\n/)[0]?.slice(0, 120) || null;
  } catch {
    return null;
  }
}

/**
 * 对单个 CLI 引擎执行完整探测（先查路径 -> 若存在再查版本号）。
 *
 * @param name 展示给人类看的引擎名称（如 `Codex CLI`）
 * @param binary 实际命令行名（如 `codex`）
 * @param role 该引擎在底座中的角色说明
 * @param versionArgs 获取版本的命令参数
 * @returns 单个 CLI 引擎的可用性报告对象
 */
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
 * 实时环境探测器（Environment Probe）。
 *
 * 【为什么要有这个模块？】
 * 你的目标是做一个“能动态调度本机多种引擎”的底座：
 *   - 写代码/改仓：探测你电脑上的 `codex` CLI 或 `agy`（Antigravity）CLI 在不在；
 *   - 需求理解/规划 TRD：探测 `GEMINI_API_KEY`（以及预留的 OpenAI / Anthropic）配没配；
 *   - 端到端验证：探测 `playwright` 浏览器测试 CLI 和 `git` 在不在。
 *
 * 安全底线：对 API Key 只返回 `configured: true/false` 布尔值，绝不在接口响应或日志里打印真实密钥。
 */
export async function probeEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): Promise<EnvironmentProbeReport> {
  // 用 Promise.all 并发探测所有本地 CLI，总耗时取决于最慢的那个（通常 < 500ms）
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

  // 根据本机实时检测结果，给出四个核心研发场景的推荐引擎路由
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
