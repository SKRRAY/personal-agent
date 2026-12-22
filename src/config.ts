import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ quiet: true });

const configSchema = z.object({
  port: z.coerce.number().int().min(1).max(65535).default(3456),
  host: z.string().min(1).default('127.0.0.1'),
  databasePath: z.string().min(1).default('./data/agent.db'),
  llmProvider: z.enum(['auto', 'gemini', 'mock']).default('auto'),
  geminiApiKey: z.string().optional().default(''),
  geminiModel: z.string().min(1).default('gemini-2.5-flash'),
  openaiApiKey: z.string().optional().default(''),
  anthropicApiKey: z.string().optional().default(''),
  agentMaxSteps: z.coerce.number().int().min(1).max(30).default(8),
  workspaceRoot: z.string().min(1).default('.'),
});

export type AppConfig = z.infer<typeof configSchema>;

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
    databasePath:
      parsed.databasePath === ':memory:'
        ? ':memory:'
        : path.resolve(parsed.databasePath),
    workspaceRoot: path.resolve(parsed.workspaceRoot),
  };
}
