/**
 * @file src/providers/mock.ts
 * @description 本地零成本、确定性模拟模型（MockProvider）。
 *
 * 【为什么在真实的 Agent 工程里一定要保留一个 MockProvider？】
 * 1. 新手/首日零门槛启动：还没申请或不想消耗 API Key 额度时，也能跑通“后端 -> 数据库 -> 工具调用 -> SSE 流”全链路；
 * 2. 自动化测试稳定可靠：CI 跑 Vitest 时绝不能依赖公网调真实大模型（又慢又花钱还不稳定），
 *    MockProvider 能 100% 确定性地触发真实工具调用，用来验证 Agent Loop、数据库写入和 SSE 推流。
 */

import crypto from 'node:crypto';
import type {
  ChatMessage,
  LLMProvider,
  LLMResponse,
  ToolCallRequest,
  ToolSchema,
} from './types.js';

export class MockProvider implements LLMProvider {
  readonly name = 'mock';
  readonly model = 'mock-router-v1';

  /**
   * 模拟一次大模型推理过程：
   * - 如果上一条消息已经是 `role === 'tool'`（说明第 1 轮已经调完工具拿回真实结果），
   *   直接把工具输出整理成最终回复并结束循环（`toolCalls: []`）；
   * - 否则根据用户指令中的关键词，决定发起对应的真实工具调用（probe / save_note / search_notes / list_workspace_files）。
   *
   * @param input.systemPrompt 系统提示词（Mock 模式下不依赖它，保留以符合统一接口）
   * @param input.messages 当前完整会话上下文
   * @param input.tools 当前已注册的可用工具 Schema 列表
   * @returns 模拟生成的文本回复或工具调用指令
   */
  async complete(input: {
    systemPrompt: string;
    messages: ChatMessage[];
    tools: ToolSchema[];
  }): Promise<LLMResponse> {
    // 取出最新一条消息（可能是用户输入，也可能是上一轮刚执行完的工具返回结果）
    const lastMessage = input.messages[input.messages.length - 1];
    // 从后往前找到最近一条用户指令，用于意图匹配
    const lastUserMessage = [...input.messages]
      .reverse()
      .find((m) => m.role === 'user');
    const query = lastUserMessage?.content ?? '';

    // 情况 1：刚拿到本地工具的执行结果 -> 结束工具调用循环，汇总输出给用户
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

    // 收集当前上下文允许调用的工具白名单，避免触发未注册的工具
    const availableToolNames = new Set(input.tools.map((t) => t.name));

    // 意图 1：用户想检查本机 CLI 引擎或环境变量 -> 触发真实 `probe_environment` 工具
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

    // 意图 2：用户想保存一条笔记/规范 -> 触发真实 `save_note` 工具写入 SQLite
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

    // 意图 3：用户想搜索知识库 -> 提取关键词并触发真实 `search_notes` 工具（走 FTS5 + 子串检索）
    if (
      /(查一下|搜索笔记|知识库|search note)/i.test(query) &&
      availableToolNames.has('search_notes')
    ) {
      // 去掉指令前缀词，只保留真正要搜的关键词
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

    // 意图 4：用户想看工作区代码仓目录 -> 触发真实 `list_workspace_files` 工具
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

    // 兜底分支：未命中特定 Mock 意图时，给出可试用的内置指令提示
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
