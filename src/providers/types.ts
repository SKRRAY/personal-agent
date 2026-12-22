/**
 * @file src/providers/types.ts
 * @description 定义与具体大模型厂商解耦的统一接口协议（Model-Agnostic Provider Contract）。
 *
 * 【架构意义】
 * 业务层（Agent Loop）永远只面向这个文件里的 `LLMProvider` 接口编程，不直接耦合 Gemini、OpenAI 或 Anthropic。
 * 以后行业出了新模型（如 DeepSeek、Claude 新版、本地 Ollama），只需要新建一个类实现 `LLMProvider`，
 * 整个底座的所有工具、数据库、SSE 接口无需改一行代码。
 */

/** 暴露给大模型的单个工具“说明书”（遵循标准 JSON Schema 规范） */
export interface ToolSchema {
  /** 工具唯一名称，模型通过这个名字来决定调用哪个工具 */
  name: string;
  /** 用自然语言告诉模型“这个工具能干嘛、什么时候该调它” */
  description: string;
  /** 工具入参的 JSON Schema 定义 */
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

/** 大模型返回的一次“工具调用请求” */
export interface ToolCallRequest {
  /** 本次调用的唯一追踪 ID（用来把调用请求和执行结果配对） */
  id: string;
  /** 模型想调用的工具名称 */
  name: string;
  /** 模型生成的参数对象（执行前会经过 ToolRegistry 的 Zod 强校验） */
  arguments: Record<string, unknown>;
}

/** 对话历史中的单条消息结构（内存中的统一表示，与数据库 `messages` 表相互映射） */
export interface ChatMessage {
  /** 消息角色：system（系统提示词）/ user（用户）/ assistant（模型）/ tool（工具返回） */
  role: 'system' | 'user' | 'assistant' | 'tool';
  /** 文本正文（对于 tool 角色，这里是工具返回结果的 JSON 或文本字符串） */
  content: string;
  /** 仅当 role === 'tool' 时存在：标记这是哪个工具的返回结果 */
  toolName?: string;
  /** 仅当 role === 'tool' 时存在：对应上一步 assistant 发起的 toolCall.id */
  toolCallId?: string;
  /** 仅当 role === 'assistant' 且模型请求了工具时存在：记录模型发出的工具调用列表 */
  toolCalls?: ToolCallRequest[];
}

/** 每次调用 `LLMProvider.complete()` 的统一返回结构 */
export interface LLMResponse {
  /** 模型生成的文本内容（如果模型决定直接调工具，这里可能为空字符串或一句简短思考） */
  text: string;
  /** 模型决定要调用的工具列表；为空数组时表示模型已经得出最终回答、循环可以结束 */
  toolCalls: ToolCallRequest[];
  /** 可选的 Token 消耗统计（用于后续成本审计与评测对比） */
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
  };
}

/**
 * 所有大模型适配器必须实现的统一契约。
 */
export interface LLMProvider {
  /** 提供方标识，如 `gemini`、`mock`、`openai` */
  readonly name: string;
  /** 具体模型标识，如 `gemini-2.5-flash` */
  readonly model: string;

  /**
   * 发起一轮模型推理。
   * @param input.systemPrompt 系统级人设与行为约束
   * @param input.messages 按时间顺序排列的完整会话上下文（含历史工具调用与结果）
   * @param input.tools 当前允许模型调用的工具 Schema 列表
   * @returns 统一格式的模型输出（文本与/或工具调用请求）
   */
  complete(input: {
    systemPrompt: string;
    messages: ChatMessage[];
    tools: ToolSchema[];
  }): Promise<LLMResponse>;
}
