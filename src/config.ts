import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

/**
 * 第一步：从项目根目录的 `.env` 文件读取环境变量，注入到 `process.env`。
 * 注意：`.env` 文件已经被写入 `.gitignore`，不会提交到 GitHub，用来安全存放你的本地密钥（如 GEMINI_API_KEY）。
 * `quiet: true` 用于避免 dotenv 在控制台打印多余的提示日志。
 */
dotenv.config({ quiet: true });

/**
 * 用 Zod 对所有环境变量做“启动期强校验 + 默认值兜底”。
 *
 * 为什么要这样做（后端常见最佳实践）：
 * 如果没有校验，拼错一个环境变量名或者端口写错，程序往往要跑到半路才莫名其妙报错；
 * 用 Zod 在启动时一次性校验，既能保证 TypeScript 拿到精确的类型（例如 port 一定是 number 而不是 string），
 * 也能在配置非法时第一时间给出清晰报错。
 */
const configSchema = z.object({
  // HTTP 后端服务监听的端口号，默认 3456（访问 http://127.0.0.1:3456）
  port: z.coerce.number().int().min(1).max(65535).default(3456),

  // 监听地址：127.0.0.1 表示仅本机可访问（开发期最安全）；如果要局域网/容器外部访问可改为 0.0.0.0
  host: z.string().min(1).default('127.0.0.1'),

  // SQLite 数据库文件存放路径：
  // - 默认 `./data/agent.db`（会在项目根目录自动创建 data 文件夹并生成 agent.db）
  // - 单元测试中会传入 `:memory:` 表示纯内存数据库（测试完自动销毁，不留垃圾文件）
  databasePath: z.string().min(1).default('./data/agent.db'),

  // 模型路由模式：
  // - auto（默认）：检测到 GEMINI_API_KEY 就自动走真实 Gemini API，没填就自动回退到零成本 MockProvider
  // - gemini：强制走 Gemini API（没填 Key 会直接报错提醒）
  // - mock：强制走本地 MockProvider（调试/离线学习时非常有用）
  llmProvider: z.enum(['auto', 'gemini', 'mock']).default('auto'),

  // Gemini API 密钥与默认模型名称（从 Google AI Studio 获取）
  geminiApiKey: z.string().optional().default(''),
  geminiModel: z.string().min(1).default('gemini-2.5-flash'),

  // 预留给后续接入 OpenAI / Anthropic API 的配置槽位（目前用于环境探测展示）
  openaiApiKey: z.string().optional().default(''),
  anthropicApiKey: z.string().optional().default(''),

  // Agent Loop 的安全熔断上限：单次任务最多允许“思考 -> 调工具”循环几轮，防止模型犯傻死循环烧光额度
  agentMaxSteps: z.coerce.number().int().min(1).max(30).default(8),

  // 允许 Agent 读文件的根目录（安全边界）：防止模型通过 `../../etc/passwd` 越权读取你电脑上的敏感文件
  workspaceRoot: z.string().min(1).default('.'),
});

export type AppConfig = z.infer<typeof configSchema>;

/**
 * 加载并标准化配置对象。
 * 支持传入自定义 `env` 参数，方便单元测试时隔离环境变量。
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = configSchema.parse({
    port: env.PORT,
    host: env.HOST,
    databasePath: env.DATABASE_PATH,
    llmProvider: env.LLM_PROVIDER,
    geminiApiKey: env.GEMINI_API_KEY,
    geminiModel: env.GEMINI_MODEL,
    openaiApiKey: env.OPENAI_API_KEY,
    anthropicApiKey: env.ANTHROPIC_API_KEY,
    agentMaxSteps: env.AGENT_MAX_STEPS,
    workspaceRoot: env.WORKSPACE_ROOT,
  });

  return {
    ...parsed,
    // 把相对路径 `./data/agent.db` 解析成绝对路径，确保不管在哪个目录启动服务，连的都是同一个库文件
    databasePath:
      parsed.databasePath === ':memory:'
        ? ':memory:'
        : path.resolve(parsed.databasePath),
    workspaceRoot: path.resolve(parsed.workspaceRoot),
  };
}
