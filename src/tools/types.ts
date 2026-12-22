/**
 * @file src/tools/types.ts
 * @description 定义工具系统（Tool System）的上下文与工具声明契约。
 */

import type { z } from 'zod';
import type { ToolSchema } from '../providers/types.js';

/**
 * 每次执行工具时由内核注入的运行时上下文。
 * 这样工具本身不需要直接去读全局 `process.env`，测试时可以轻松替换工作目录。
 */
export interface ToolContext {
  /** 允许文件读取工具访问的根目录边界（用于防止路径穿越） */
  workspaceRoot: string;
}

/**
 * 单个工具的完整定义（泛型 `TSchema` 自动推导 `execute(args)` 的强类型，告别 `any`）。
 */
export interface ToolDefinition<TSchema extends z.ZodObject<z.ZodRawShape>> {
  /** 工具唯一名称，建议用 snake_case（如 `search_notes`），方便大模型稳定命中 */
  name: string;
  /** 给大模型看的工具说明书：写得越清晰，模型选对工具的概率越高 */
  description: string;
  /** 运行时参数校验器（Zod）：在大模型输出 JSON 后、真正执行代码前拦截非法参数 */
  inputSchema: TSchema;
  /** 暴露给大模型 API 的 JSON Schema 参数结构 */
  jsonSchema: ToolSchema['parameters'];
  /**
   * 工具真正的执行逻辑。
   * @param args 已通过 `inputSchema` 校验且类型安全的参数对象
   * @param ctx 运行时上下文（如 `workspaceRoot`）
   * @returns 任意可 JSON 序列化的对象或字符串，会作为 `tool_result` 返回给大模型
   */
  execute: (
    args: z.infer<TSchema>,
    ctx: ToolContext,
  ) => Promise<unknown> | unknown;
}
