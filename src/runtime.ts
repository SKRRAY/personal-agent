import { type AppConfig, loadConfig } from './config.js';
import { openDatabase, type SqliteDatabase } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { AgentRepository } from './db/repositories.js';
import { createProvider } from './providers/factory.js';
import type { LLMProvider } from './providers/types.js';
import { createDefaultToolRegistry } from './tools/builtin.js';
import type { ToolRegistry } from './tools/registry.js';

export interface PersonalAgentRuntime {
  config: AppConfig;
  db: SqliteDatabase;
  repo: AgentRepository;
  provider: LLMProvider;
  tools: ToolRegistry;
  close: () => void;
}

/**
 * 装配入口（Composition Root）。
 *
 * 【前端同学可以把它类比成 React 项目的根入口 `AppProvider`】
 * 整个系统启动时，不管你是从 HTTP Server（`pnpm dev`）、CLI（`pnpm cli`）还是单元测试进来，
 * 都会先调用 `createRuntime()`，按固定顺序完成 5 件事：
 *   1. 读取并校验 `.env` 配置（`loadConfig`）
 *   2. 打开 SQLite 数据库文件并开启 WAL 模式（`openDatabase`）
 *   3. 自动执行建表/升级迁移脚本（`runMigrations`）
 *   4. 初始化数据访问层（`AgentRepository`）和内置工具集（`createDefaultToolRegistry`）
 *   5. 按配置决定使用真实 `GeminiProvider` 还是本地零成本 `MockProvider`（`createProvider`）
 *
 * 这样设计的好处：支持传入 `overrides` 覆盖任意依赖（比如测试时换成 `:memory:` 内存库和假模型），极好维护。
 */
export function createRuntime(overrides?: {
  config?: Partial<AppConfig>;
  provider?: LLMProvider;
}): PersonalAgentRuntime {
  const baseConfig = loadConfig();
  const config: AppConfig = {
    ...baseConfig,
    ...overrides?.config,
  };

  const db = openDatabase(config.databasePath);
  runMigrations(db);

  const repo = new AgentRepository(db);
  const provider = overrides?.provider ?? createProvider(config);
  const tools = createDefaultToolRegistry(repo);

  return {
    config,
    db,
    repo,
    provider,
    tools,
    // 进程退出或单测结束时调用，安全刷新 WAL 日志并释放 SQLite 文件句柄
    close: () => db.close(),
  };
}
