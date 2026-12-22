import crypto from 'node:crypto';
import type {
  ChatMessage,
  LLMProvider,
  LLMResponse,
  ToolCallRequest,
  ToolSchema,
} from './types.js';

interface GeminiPart {
  text?: string;
  functionCall?: {
    name: string;
    args?: Record<string, unknown>;
  };
  functionResponse?: {
    name: string;
    response: Record<string, unknown>;
  };
}

interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

interface GeminiApiResponse {
  candidates?: Array<{
    content?: {
      parts?: GeminiPart[];
    };
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
  };
  error?: {
    code?: number;
    message?: string;
  };
}

/**
 * 协议转换层：把我们内部统一的 `ChatMessage[]` 翻译成 Google Gemini REST API 要求的 `contents` 格式。
 *
 * 【几个 Gemini 协议细节（踩坑总结）】
 * 1. Gemini 的角色名只有 `user` 和 `model`（没有 `assistant` 和 `tool`）；
 * 2. 我们执行完本地工具后的返回结果，需要包装成 `role: 'user'` 里的 `functionResponse` 块；
 * 3. 如果模型一轮同时请求了 2 个工具，Gemini 要求这 2 个 `functionResponse` 合并进同一个 `user` turn 的 `parts` 数组里，
 *    不能拆成连续两条 `user` 消息，所以下面做了自动合并处理。
 */
function toGeminiContents(messages: ChatMessage[]): GeminiContent[] {
  const contents: GeminiContent[] = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      // system prompt 在 Gemini 里通过顶层 `system_instruction` 字段单独传递
      continue;
    }

    if (msg.role === 'user') {
      contents.push({
        role: 'user',
        parts: [{ text: msg.content }],
      });
      continue;
    }

    if (msg.role === 'assistant') {
      const parts: GeminiPart[] = [];
      if (msg.content) {
        parts.push({ text: msg.content });
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        for (const call of msg.toolCalls) {
          parts.push({
            functionCall: {
              name: call.name,
              args: call.arguments,
            },
          });
        }
      }
      if (parts.length > 0) {
        contents.push({ role: 'model', parts });
      }
      continue;
    }

    if (msg.role === 'tool') {
      // Gemini 的 functionResponse.response 必须是一个 JSON 对象（不能是裸数组或纯字符串）
      let responsePayload: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(msg.content);
        responsePayload =
          parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : { output: parsed };
      } catch {
        responsePayload = { output: msg.content };
      }

      const part: GeminiPart = {
        functionResponse: {
          name: msg.toolName ?? 'unknown_tool',
          response: responsePayload,
        },
      };

      // 合并同一轮产生的多个工具返回结果
      const prev = contents[contents.length - 1];
      if (
        prev &&
        prev.role === 'user' &&
        prev.parts.every((p) => Boolean(p.functionResponse))
      ) {
        prev.parts.push(part);
      } else {
        contents.push({ role: 'user', parts: [part] });
      }
    }
  }

  return contents;
}

/**
 * 原生 Gemini REST API 适配器。
 *
 * 【为什么直接用 Node 22 原生 `fetch` 而不引重型 SDK？】
 * 1. 透明好学：你能直接看清“发给大模型的 HTTP 请求体到底长什么样”，彻底祛魅 Function Calling；
 * 2. 零额外依赖：不担心第三方 SDK 频繁大改版；
 * 3. 安全传 Key：把 `GEMINI_API_KEY` 放在 HTTP Header（`x-goog-api-key`）里，而不是拼在 URL `?key=...` 里，避免日志泄露密钥。
 */
export class GeminiProvider implements LLMProvider {
  readonly name = 'gemini';

  constructor(
    private readonly apiKey: string,
    readonly model: string = 'gemini-2.5-flash',
    private readonly baseUrl: string = 'https://generativelanguage.googleapis.com/v1beta',
  ) {
    if (!apiKey.trim()) {
      throw new Error('GEMINI_API_KEY is required to initialize GeminiProvider');
    }
  }

  async complete(input: {
    systemPrompt: string;
    messages: ChatMessage[];
    tools: ToolSchema[];
  }): Promise<LLMResponse> {
    const endpoint = `${this.baseUrl}/models/${encodeURIComponent(this.model)}:generateContent`;

    const body: Record<string, unknown> = {
      system_instruction: {
        parts: [{ text: input.systemPrompt }],
      },
      contents: toGeminiContents(input.messages),
    };

    // 把本机已注册的工具说明书挂给 Gemini，模型就知道自己有哪些工具可以调用
    if (input.tools.length > 0) {
      body.tools = [
        {
          functionDeclarations: input.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          })),
        },
      ];
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': this.apiKey,
      },
      body: JSON.stringify(body),
    });

    const data = (await res.json()) as GeminiApiResponse;
    if (!res.ok) {
      const detail = data.error?.message ?? `HTTP ${res.status}`;
      throw new Error(`Gemini API request failed: ${detail}`);
    }

    // 解析 Gemini 返回的 parts：可能同时包含“思考文字（text）”和“工具调用指令（functionCall）”
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    const textChunks: string[] = [];
    const toolCalls: ToolCallRequest[] = [];

    for (const part of parts) {
      if (part.text) {
        textChunks.push(part.text);
      }
      if (part.functionCall) {
        toolCalls.push({
          id: `call_${crypto.randomUUID().slice(0, 10)}`,
          name: part.functionCall.name,
          arguments: part.functionCall.args ?? {},
        });
      }
    }

    return {
      text: textChunks.join('\n').trim(),
      toolCalls,
      usage: {
        promptTokens: data.usageMetadata?.promptTokenCount,
        completionTokens: data.usageMetadata?.candidatesTokenCount,
      },
    };
  }
}
