/**
 * @file src/core/types.ts
 * @description 定义 Agent 运行过程中对外发出的全部流式事件（AgentEvent）。
 *
 * 【为什么用 TypeScript 辨别联合类型（Discriminated Union）？】
 * 所有事件都带有一个字面量字段 `type`，这样不管是在 CLI、HTTP SSE 服务端还是前端界面里，
 * 只要写 `if (event.type === 'tool_call')`，TypeScript 就能自动精确收窄类型，
 * 避免漏字段或把 `tool_call` 和 `delta` 的字段搞混。
 */

import type { TraceSpanRecord } from '../db/repositories.js';

export type AgentEvent =
  /**
   * 1. 会话首帧事件：每次调用 `runAgentStream` 最先发出。
   * 调用方（前端/CLI/SDK）拿到 `sessionId` 后，下一轮追问原样传回即可续接上下文。
   */
  | {
      type: 'session';
      /** 当前会话 ID（存放在 SQLite `sessions.id`） */
      sessionId: string;
      /** 本次单轮执行的审计 ID（存放在 SQLite `task_runs.id`） */
      runId: string;
      /** 实际命中的模型提供方，如 `gemini` 或 `mock` */
      provider: string;
      /** 实际调用的模型名，如 `gemini-2.5-flash` */
      model: string;
    }
  /**
   * 2. 循环步进事件：Agent Loop 每进入新的一轮 `while` 循环时发出。
   * 前端可用来渲染“思考进度：第 2 / 8 步”。
   */
  | {
      type: 'step';
      /** 当前是第几轮（从 1 开始计数） */
      step: number;
      /** 最大允许步数（熔断阈值） */
      maxSteps: number;
    }
  /**
   * 3. 思考过程事件：当模型决定调用工具前，顺带输出的一段解释性文字。
   */
  | {
      type: 'thought';
      step: number;
      text: string;
    }
  /**
   * 4. 工具调用发起事件：模型决定调用某个本地工具时发出（尚未执行完）。
   * 前端可据此渲染“正在执行 probe_environment...”的加载卡片。
   */
  | {
      type: 'tool_call';
      step: number;
      /** 单次工具调用的唯一 ID，用于把 `tool_call` 与后续的 `tool_result` 一一配对 */
      callId: string;
      /** 工具名称（对应 ToolRegistry 中注册的 name） */
      name: string;
      /** 模型生成的入参 JSON 对象 */
      arguments: Record<string, unknown>;
    }
  /**
   * 5. 工具执行结果事件：本地工具执行完毕后发出。
   * 注意：即使工具校验失败或内部抛错，也会以 `ok: false` 发出，而不是直接崩掉流。
   */
  | {
      type: 'tool_result';
      step: number;
      callId: string;
      name: string;
      /** true 表示执行成功；false 表示参数非法或执行异常 */
      ok: boolean;
      /** 序列化后的结果字符串（会同时写进数据库并喂回给下一轮模型） */
      output: string;
    }
  /**
   * 6. 节点追踪事件（Trace Span）：每当一个 LLM 推理节点或本地工具节点执行完毕并落库后实时发出。
   * 前端收到后可立刻在右侧瀑布图中追加一条带精确毫秒耗时与完整 I/O 的节点。
   */
  | {
      type: 'span';
      span: TraceSpanRecord;
    }
  /**
   * 7. 文本增量事件：最终回答的分片内容，前端/CLI 收到后直接拼接渲染即可实现打字机效果。
   */
  | {
      type: 'delta';
      text: string;
    }
  /**
   * 8. 结束事件：整个 Agent Loop 正常收尾，或者触发 `max_steps` 安全熔断时发出。
   */
  | {
      type: 'done';
      sessionId: string;
      runId: string;
      /** 本次任务实际消耗的循环步数 */
      steps: number;
      /** `completed` 表示模型正常收尾；`max_steps` 表示触达最大步数上限被熔断 */
      status: 'completed' | 'max_steps';
      /** 完整的最终回答文本 */
      finalAnswer: string;
    }
  /**
   * 9. 异常终止事件：遇到网络断开、API Key 无效等不可恢复错误时发出。
   */
  | {
      type: 'error';
      sessionId: string;
      runId: string;
      message: string;
    };
