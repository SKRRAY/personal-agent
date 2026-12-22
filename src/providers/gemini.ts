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

function toGeminiContents(messages: ChatMessage[]): GeminiContent[] {
  const contents: GeminiContent[] = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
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

      // Group consecutive tool responses into one user turn (Gemini requirement)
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
 * Direct Gemini REST API adapter using native Fetch (zero SDK bloat).
 * Sends API key in `x-goog-api-key` header instead of URL query string.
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
