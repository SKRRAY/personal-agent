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
 * Composition root: wires config, SQLite + auto-migrations, repositories, tools, and LLM provider.
 * Shared cleanly by CLI, HTTP Server, and automated tests.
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
    close: () => db.close(),
  };
}
