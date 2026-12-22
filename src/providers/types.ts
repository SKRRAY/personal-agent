export interface ToolSchema {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface ToolCallRequest {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolName?: string;
  toolCallId?: string;
  toolCalls?: ToolCallRequest[];
}

export interface LLMResponse {
  text: string;
  toolCalls: ToolCallRequest[];
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
  };
}

/**
 * Model-agnostic provider contract.
 * Adding OpenAI, Anthropic, DeepSeek, or local Ollama means implementing this single interface.
 */
export interface LLMProvider {
  readonly name: string;
  readonly model: string;
  complete(input: {
    systemPrompt: string;
    messages: ChatMessage[];
    tools: ToolSchema[];
  }): Promise<LLMResponse>;
}
