import type { z } from 'zod';
import type { ToolSchema } from '../providers/types.js';

export interface ToolContext {
  workspaceRoot: string;
}

export interface ToolDefinition<TSchema extends z.ZodObject<z.ZodRawShape>> {
  name: string;
  description: string;
  inputSchema: TSchema;
  jsonSchema: ToolSchema['parameters'];
  execute: (
    args: z.infer<TSchema>,
    ctx: ToolContext,
  ) => Promise<unknown> | unknown;
}
