import type { z } from 'zod';
import type { ToolSchema } from '../providers/types.js';
import type { ToolContext, ToolDefinition } from './types.js';

/**
 * 工具注册中心（Tool Registry）。
 *
 * 【为什么不能直接把大模型返回的 JSON 扔给函数跑？】
 * 大模型本质上是概率输出，偶尔会传错字段名、漏掉必填参数、或者把数字传成字符串。
 * 所以 ToolRegistry 承担了三道防线：
 *   1. `listSchemas()`：把所有工具的名字、用途和 JSON Schema 打包发给大模型；
 *   2. `inputSchema.safeParse(rawArgs)`：执行前先用 Zod 强校验大模型传来的参数；
 *   3. `try / catch` 兜底：不管校验失败还是工具内部抛异常，都不让后端进程崩掉，
 *      而是返回 `{ ok: false, output: JSON.stringify({ error: ... }) }`，把错误喂回给大模型让它自己修正参数重试。
 */
export class ToolRegistry {
  private readonly tools = new Map<
    string,
    ToolDefinition<z.ZodObject<z.ZodRawShape>>
  >();

  /**
   * 注册一个新工具到中心注册表（同名工具会覆盖旧定义）。
   * @param tool 包含名称、说明、Zod 校验器与执行函数的完整工具定义
   */
  register<TSchema extends z.ZodObject<z.ZodRawShape>>(
    tool: ToolDefinition<TSchema>,
  ): void {
    this.tools.set(
      tool.name,
      tool as unknown as ToolDefinition<z.ZodObject<z.ZodRawShape>>,
    );
  }

  /** 导出所有工具的 JSON Schema，传给 LLMProvider 的 tools 字段 */
  listSchemas(): ToolSchema[] {
    return Array.from(this.tools.values()).map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.jsonSchema,
    }));
  }

  /**
   * 判断某个工具名称是否已注册。
   * @param name 工具名称
   * @returns 已注册返回 `true`，否则返回 `false`
   */
  has(name: string): boolean {
    return this.tools.has(name);
  }

  /** 按工具名查找 -> Zod 校验参数 -> 安全执行并统一序列化输出 */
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
