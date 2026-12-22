import crypto from 'node:crypto';
import type {
  ChatMessage,
  LLMProvider,
  LLMResponse,
  ToolSchema,
} from './types.js';

/**
 * Deterministic local MockProvider for Day-1 learning, offline development, and automated tests.
 * Exercises real tool calls (probe_environment, save_note, search_notes, list_workspace_files)
 * so you can inspect the complete Agent while-loop, DB persistence, and SSE stream at $0 cost.
 */
export class MockProvider implements LLMProvider {
  readonly name = 'mock';
  readonly model = 'mock-router-v1';

  async complete(input: {
    systemPrompt: string;
    messages: ChatMessage[];
    tools: ToolSchema[];
  }): Promise<LLMResponse> {
    const lastMessage = input.messages[input.messages.length - 1];
    const lastUserMessage = [...input.messages]
      .reverse()
      .find((m) => m.role === 'user');
    const query = lastUserMessage?.content ?? '';

    // Step 2: if the previous message was a tool result, synthesize a clear final response
    if (lastMessage?.role === 'tool') {
      const toolName = lastMessage.toolName ?? 'tool';
      return {
        text: [
          `[Mock 模式已完成工具调用: ${toolName}]`,
          '',
          `工具返回结果：`,
          lastMessage.content,
          '',
          `提示：当前运行在本地零成本 MockProvider。在 .env 中填入 GEMINI_API_KEY 后，系统会自动切换为真实 Gemini API 推理。`,
        ].join('\n'),
        toolCalls: [],
      };
    }

    const availableToolNames = new Set(input.tools.map((t) => t.name));

    // Intent 1: Environment check
    if (
      /(环境|检测|probe|codex|agy|cli|引擎)/i.test(query) &&
      availableToolNames.has('probe_environment')
    ) {
      return {
        text: '我先检测一下当前机器上已安装的 CLI 引擎和 API 配置。',
        toolCalls: [
          {
            id: `call_${crypto.randomUUID().slice(0, 8)}`,
            name: 'probe_environment',
            arguments: {},
          },
        ],
      };
    }

    // Intent 2: Save note
    if (
      /(记住|记一条|保存笔记|save note)/i.test(query) &&
      availableToolNames.has('save_note')
    ) {
      return {
        text: '好的，我先把这条信息写入你的个人 SQLite 知识库。',
        toolCalls: [
          {
            id: `call_${crypto.randomUUID().slice(0, 8)}`,
            name: 'save_note',
            arguments: {
              title: query.slice(0, 40),
              content: query,
              tags: ['inbox', 'agent'],
            },
          },
        ],
      };
    }

    // Intent 3: Search notes
    if (
      /(查一下|搜索笔记|知识库|search note)/i.test(query) &&
      availableToolNames.has('search_notes')
    ) {
      const cleanedQuery = query
        .replace(/(查一下|搜索笔记|在知识库里|知识库|search note)/gi, '')
        .trim();
      return {
        text: '我来检索一下你的个人知识库。',
        toolCalls: [
          {
            id: `call_${crypto.randomUUID().slice(0, 8)}`,
            name: 'search_notes',
            arguments: {
              query: cleanedQuery || query,
            },
          },
        ],
      };
    }

    // Intent 4: Inspect workspace files
    if (
      /(目录|文件|代码仓|workspace|files)/i.test(query) &&
      availableToolNames.has('list_workspace_files')
    ) {
      return {
        text: '我先查看当前工作区的目录结构。',
        toolCalls: [
          {
            id: `call_${crypto.randomUUID().slice(0, 8)}`,
            name: 'list_workspace_files',
            arguments: { dir: '.' },
          },
        ],
      };
    }

    return {
      text: [
        `收到你的指令：「${query}」`,
        '',
        '当前处于 MockProvider 模式（零 API 费用）。你可以试试下面这些带真实工具调用的指令：',
        '- 「帮我检测当前环境有哪些 CLI 引擎」',
        '- 「记住：我们的前端项目统一使用 pnpm 和 TypeScript」',
        '- 「搜索笔记 TypeScript」',
        '- 「看看当前代码仓的目录文件」',
        '',
        '配置 .env 中的 GEMINI_API_KEY 后即可无缝切换到真实 Gemini API。',
      ].join('\n'),
      toolCalls: [],
    };
  }
}
