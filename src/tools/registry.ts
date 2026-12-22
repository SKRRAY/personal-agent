import type { z } from 'zod';
import type { ToolSchema } from '../providers/types.js';
import type { ToolContext, ToolDefinition } from './types.js';

/**
 * Central tool registry:
 * - Exposes JSON Schemas to the LLM
 * - Validates every LLM-generated tool argument with Zod before execution
 * - Catches runtime failures cleanly so the Agent Loop can observe and recover
 */
export class ToolRegistry {
  private readonly tools = new Map<
    string,
    ToolDefinition<z.ZodObject<z.ZodRawShape>>
  >();

  register<TSchema extends z.ZodObject<z.ZodRawShape>>(
    tool: ToolDefinition<TSchema>,
  ): void {
    this.tools.set(
      tool.name,
      tool as unknown as ToolDefinition<z.ZodObject<z.ZodRawShape>>,
    );
  }

  listSchemas(): ToolSchema[] {
    return Array.from(this.tools.values()).map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.jsonSchema,
    }));
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  async execute(
    name: string,
    rawArgs: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<{ ok: boolean; output: string }> {
    const tool = this.tools.get(name);
    if (!tool) {
      return {
        ok: false,
        output: JSON.stringify({ error: `Unknown tool: ${name}` }),
      };
    }

    const parsed = tool.inputSchema.safeParse(rawArgs);
    if (!parsed.success) {
      return {
        ok: false,
        output: JSON.stringify({
          error: 'Invalid tool arguments',
          issues: parsed.error.issues.map((i) => ({
            path: i.path.join('.'),
            message: i.message,
          })),
        }),
      };
    }

    try {
      const result = await tool.execute(parsed.data, ctx);
      const output =
        typeof result === 'string' ? result : JSON.stringify(result, null, 2);
      return { ok: true, output };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unexpected tool error';
      return {
        ok: false,
        output: JSON.stringify({ error: message }),
      };
    }
  }
}
