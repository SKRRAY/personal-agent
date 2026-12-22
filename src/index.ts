/**
 * @file src/index.ts
 * @description 整个 `personal-agent` 包的统一对外导出入口（Barrel File）。
 *
 * 【使用场景】
 * 当其他项目（前端应用、公司协作平台后台、外部脚本）把本仓库作为 SDK 或本地包引入时，
 * 只需要从这个入口按需 import，而不用关心内部目录结构怎么重构。
 */

// 1. 配置与装配入口
export { loadConfig, type AppConfig } from './config.js';
export { createRuntime, type PersonalAgentRuntime } from './runtime.js';

// 2. 核心 Agent Loop 与事件类型
export { runAgent, runAgentStream, DEFAULT_SYSTEM_PROMPT } from './core/loop.js';
export type { AgentEvent } from './core/types.js';

// 3. 数据库连接、迁移与 Repository
export { openDatabase, type SqliteDatabase } from './db/client.js';
export { runMigrations } from './db/migrate.js';
export {
  AgentRepository,
  type MemoryNoteRecord,
  type MessageRecord,
  type SessionRecord,
  type TaskRunRecord,
  type TraceSpanRecord,
} from './db/repositories.js';

// 4. 实时环境探测与本机 CLI 调度
export {
  probeEnvironment,
  type ApiProviderStatus,
  type CliEngineStatus,
  type EngineRecommendations,
  type EnvironmentProbeReport,
} from './probe/environment.js';
export { runCliEngine } from './providers/cli-runner.js';

// 5. 模型提供方（LLM Providers）
export { createProvider } from './providers/factory.js';
export { GeminiProvider } from './providers/gemini.js';
export { MockProvider } from './providers/mock.js';
export type {
  ChatMessage,
  LLMProvider,
  LLMResponse,
  ToolCallRequest,
  ToolSchema,
} from './providers/types.js';

// 6. 工具系统（Tool Registry & Built-in Tools）
export { createDefaultToolRegistry } from './tools/builtin.js';
export { ToolRegistry } from './tools/registry.js';
export type { ToolContext, ToolDefinition } from './tools/types.js';

// 7. 外部对接入口：HTTP App 与零依赖 TypeScript SDK
export { createApp } from './server/app.js';
export {
  PersonalAgentClient,
  type PersonalAgentClientOptions,
  type TaskInput,
} from './sdk/client.js';
