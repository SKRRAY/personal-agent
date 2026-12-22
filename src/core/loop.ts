import type { AgentRepository, MessageRecord } from '../db/repositories.js';
import type { ChatMessage, LLMProvider, ToolCallRequest } from '../providers/types.js';
import type { ToolRegistry } from '../tools/registry.js';
import type { AgentEvent } from './types.js';

export const DEFAULT_SYSTEM_PROMPT = `You are Personal Agent, an engineering-focused personal AI orchestrator.
Your job is to help the user inspect their local environment/engines, manage their personal knowledge base, read workspace repositories, plan TRDs, and coordinate local CLI engines (like codex and agy).
Be concise, factual, and always prefer calling tools to verify facts rather than guessing.`;

export interface RunAgentInput {
  query: string;
  sessionId?: string;
  channel?: string;
  systemPrompt?: string;
  maxSteps?: number;
}

export interface RunAgentDeps {
  repo: AgentRepository;
  provider: LLMProvider;
  tools: ToolRegistry;
  workspaceRoot: string;
  defaultMaxSteps: number;
}

/**
 * 把 SQLite 数据库里存的平铺行记录（MessageRecord），还原成大模型 API 需要的对话历史结构（ChatMessage）。
 * 重点：`toolCallsJson` 在数据库里是 JSON 字符串，这里反序列化回对象数组，模型就能记住自己上一步调了什么工具。
 */
function hydrateHistory(records: MessageRecord[]): ChatMessage[] {
  return records.map((row) => {
    let toolCalls: ToolCallRequest[] | undefined;
    if (row.toolCallsJson) {
      try {
        toolCalls = JSON.parse(row.toolCallsJson) as ToolCallRequest[];
      } catch {
        toolCalls = undefined;
      }
    }

    return {
      role: row.role,
      content: row.content,
      toolName: row.toolName ?? undefined,
      toolCallId: row.toolCallId ?? undefined,
      toolCalls,
    };
  });
}

/** 将最终文本切成小块，通过 `delta` 事件模拟/承载流式逐字输出，保持前端和 CLI 的一致消费方式 */
function chunkText(text: string, chunkSize = 24): string[] {
  if (!text) return [];
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += chunkSize) {
    chunks.push(text.slice(i, i + chunkSize));
  }
  return chunks;
}

/**
 * 【全仓最核心文件】原生 Agent `while` 循环（零黑盒框架）。
 *
 * 为什么用 `async function*`（AsyncGenerator 异步生成器）来写？
 * 因为一个 Agent 任务可能要连续思考 3~5 步、调用好几个工具：
 *   - 如果用普通 `async function` 返回 Promise，调用方必须干等全部跑完才能拿到最终字符串，体验很差；
 *   - 用 `async function*` + `yield`，每跑完一个动作（开始会话 -> 思考 -> 调工具 -> 工具返回 -> 吐字 -> 完成），
 *     就可以实时把事件吐给外层：
 *       • CLI 直接 `for await` 打印到终端；
 *       • HTTP Server 直接 `for await` 转成 SSE 推送给浏览器或 SDK。
 *
 * 【完整执行流程】
 * 1. 找到已有会话（支持多轮连续追问）或创建新会话，把用户这句话写入 `messages` 表；
 * 2. 在 `task_runs` 表里新建一条 `status='running'` 的执行记录，开始计时；
 * 3. 从数据库加载该会话的历史消息 + 所有已注册工具的 JSON Schema；
 * 4. 进入核心 `while (step < maxSteps)` 循环：
 *    - 调 `provider.complete(...)` 让大模型做决策；
 *    - 分支 A：模型没有请求调用工具 -> 说明已经得出最终答案 -> 存库、发 `delta` + `done`、退出循环；
 *    - 分支 B：模型请求调用 1~N 个工具 -> 逐个经过 Zod 校验后执行 -> 把真实结果作为 `role='tool'` 写回数据库和内存数组 -> 继续下一轮循环让模型基于工具结果接着推理；
 * 5. 如果超过 `maxSteps` 还没收尾，触发安全熔断（`status='max_steps'`），防止死循环烧光 API 费用。
 */
export async function* runAgentStream(
  input: RunAgentInput,
  deps: RunAgentDeps,
): AsyncGenerator<AgentEvent, void, void> {
  const maxSteps = input.maxSteps ?? deps.defaultMaxSteps;
  const systemPrompt = input.systemPrompt ?? DEFAULT_SYSTEM_PROMPT;

  // 1. 准备会话（如果传了已有 sessionId 就续聊，否则自动开一个新会话）
  const existingSession = input.sessionId
    ? deps.repo.getSession(input.sessionId)
    : null;
  const session =
    existingSession ??
    deps.repo.createSession({
      id: input.sessionId,
      title: input.query.slice(0, 60),
      channel: input.channel ?? 'cli',
    });

  // 先把用户的输入落库，确保哪怕后面网络报错，用户发过的指令也不会丢
  deps.repo.addMessage({
    sessionId: session.id,
    role: 'user',
    content: input.query,
  });

  // 2. 创建本次运行的审计记录，用于追踪步数、状态与总耗时
  const startedAtMs = Date.now();
  const run = deps.repo.createTaskRun({
    sessionId: session.id,
    query: input.query,
    provider: deps.provider.name,
    model: deps.provider.model,
  });

  // 推送首帧元信息，前端/CLI 拿到 sessionId 后，下一轮追问带上它就能记住上下文
  yield {
    type: 'session',
    sessionId: session.id,
    runId: run.id,
    provider: deps.provider.name,
    model: deps.provider.model,
  };

  // 3. 加载最近 60 条历史消息（包含刚刚写入的用户消息）+ 工具说明书列表
  const messages = hydrateHistory(deps.repo.listMessages(session.id, 60));
  const toolSchemas = deps.tools.listSchemas();

  let step = 0;

  try {
    // 4. 核心 Agent 循环：只要没超过最大步数，就持续“问模型 -> 跑工具 -> 喂结果”
    while (step < maxSteps) {
      step += 1;
      yield { type: 'step', step, maxSteps };

      // 快照发给本轮大模型的完整输入，用于节点级 Trace 复盘（避免后续 push 污染历史快照）
      const llmStartedAtMs = Date.now();
      const llmStartedAt = new Date(llmStartedAtMs).toISOString();
      const llmInputSnapshot = {
        systemPrompt,
        messageCount: messages.length,
        messages: messages.map((m) => ({ ...m })),
        tools: toolSchemas.map((t) => t.name),
      };

      let response;
      try {
        response = await deps.provider.complete({
          systemPrompt,
          messages,
          tools: toolSchemas,
        });
      } catch (llmError) {
        // 模型调用失败也记录成一条 status='error' 的 LLM Span，方便前端一眼定位报错原因与耗时
        const llmEndedAtMs = Date.now();
        const errMsg =
          llmError instanceof Error ? llmError.message : 'LLM call failed';
        const errorSpan = deps.repo.recordSpan({
          runId: run.id,
          sessionId: session.id,
          step,
          kind: 'llm',
          name: `${deps.provider.name}/${deps.provider.model}`,
          status: 'error',
          startedAt: llmStartedAt,
          endedAt: new Date(llmEndedAtMs).toISOString(),
          durationMs: llmEndedAtMs - llmStartedAtMs,
          input: llmInputSnapshot,
          output: { error: errMsg },
          errorMessage: errMsg,
        });
        yield { type: 'span', span: errorSpan };
        throw llmError;
      }

      // 记录本次 LLM 推理节点的完整耗时、决策结果与 Token 消耗，并实时通过 SSE 推送给前端瀑布图
      const llmEndedAtMs = Date.now();
      const llmSpan = deps.repo.recordSpan({
        runId: run.id,
        sessionId: session.id,
        step,
        kind: 'llm',
        name: `${deps.provider.name}/${deps.provider.model}`,
        status: 'ok',
        startedAt: llmStartedAt,
        endedAt: new Date(llmEndedAtMs).toISOString(),
        durationMs: llmEndedAtMs - llmStartedAtMs,
        input: llmInputSnapshot,
        output: {
          decision: response.toolCalls.length > 0 ? 'tool_call' : 'final_answer',
          text: response.text,
          toolCalls: response.toolCalls,
        },
        promptTokens: response.usage?.promptTokens ?? null,
        completionTokens: response.usage?.completionTokens ?? null,
      });
      yield { type: 'span', span: llmSpan };

      // 分支 A：模型不再请求工具，说明它已经准备好最终回答
      if (response.toolCalls.length === 0) {
        const finalAnswer = response.text || '(No response generated)';

        deps.repo.addMessage({
          sessionId: session.id,
          role: 'assistant',
          content: finalAnswer,
          model: deps.provider.model,
        });

        deps.repo.finishTaskRun({
          id: run.id,
          status: 'completed',
          steps: step,
          finalAnswer,
          startedAtMs,
        });

        for (const chunk of chunkText(finalAnswer)) {
          yield { type: 'delta', text: chunk };
        }

        yield {
          type: 'done',
          sessionId: session.id,
          runId: run.id,
          steps: step,
          status: 'completed',
          finalAnswer,
        };
        return;
      }

      // 分支 B：模型决定调用工具（有时模型会在调工具前附带一段简短思考文字）
      if (response.text) {
        yield { type: 'thought', step, text: response.text };
      }

      // 把“模型发出了哪些工具调用请求”同时写入数据库和当前上下文数组
      deps.repo.addMessage({
        sessionId: session.id,
        role: 'assistant',
        content: response.text,
        toolCallsJson: JSON.stringify(response.toolCalls),
        model: deps.provider.model,
      });

      messages.push({
        role: 'assistant',
        content: response.text,
        toolCalls: response.toolCalls,
      });

      // 逐个执行模型请求的工具，并把真实执行结果反馈给下一轮循环
      for (const call of response.toolCalls) {
        yield {
          type: 'tool_call',
          step,
          callId: call.id,
          name: call.name,
          arguments: call.arguments,
        };

        const toolStartedAtMs = Date.now();
        const toolStartedAt = new Date(toolStartedAtMs).toISOString();
        const execution = await deps.tools.execute(call.name, call.arguments, {
          workspaceRoot: deps.workspaceRoot,
        });
        const toolEndedAtMs = Date.now();

        // 持久化本次工具节点的执行状态（ok/error）、精确耗时与输入输出，并实时推流
        const toolSpan = deps.repo.recordSpan({
          runId: run.id,
          sessionId: session.id,
          step,
          kind: 'tool',
          name: call.name,
          status: execution.ok ? 'ok' : 'error',
          startedAt: toolStartedAt,
          endedAt: new Date(toolEndedAtMs).toISOString(),
          durationMs: toolEndedAtMs - toolStartedAtMs,
          input: {
            callId: call.id,
            arguments: call.arguments,
          },
          output: execution.output,
          errorMessage: execution.ok ? null : execution.output.slice(0, 300),
        });
        yield { type: 'span', span: toolSpan };

        deps.repo.addMessage({
          sessionId: session.id,
          role: 'tool',
          content: execution.output,
          toolName: call.name,
          toolCallId: call.id,
        });

        messages.push({
          role: 'tool',
          content: execution.output,
          toolName: call.name,
          toolCallId: call.id,
        });

        yield {
          type: 'tool_result',
          step,
          callId: call.id,
          name: call.name,
          ok: execution.ok,
          output: execution.output,
        };
      }
    }

    // 5. 安全熔断：跑满 maxSteps 还没收尾，强制停止并记录状态为 max_steps
    const fallbackAnswer = `Reached safety limit of ${maxSteps} steps without a final answer.`;
    deps.repo.addMessage({
      sessionId: session.id,
      role: 'assistant',
      content: fallbackAnswer,
      model: deps.provider.model,
    });

    deps.repo.finishTaskRun({
      id: run.id,
      status: 'max_steps',
      steps: step,
      finalAnswer: fallbackAnswer,
      startedAtMs,
    });

    yield {
      type: 'done',
      sessionId: session.id,
      runId: run.id,
      steps: step,
      status: 'max_steps',
      finalAnswer: fallbackAnswer,
    };
  } catch (error) {
    // 捕获网络异常、API Key 错误等未预期失败：记录到 task_runs 并优雅推送 error 事件，避免整个服务崩溃
    const message =
      error instanceof Error ? error.message : 'Unknown error in agent loop';

    deps.repo.finishTaskRun({
      id: run.id,
      status: 'failed',
      steps: step,
      errorMessage: message,
      startedAtMs,
    });

    yield {
      type: 'error',
      sessionId: session.id,
      runId: run.id,
      message,
    };
  }
}

/**
 * 同步收集包装器：适合不关心流式过程、只想一次性拿完整 JSON 结果的场景（例如 Webhook 或单元测试）。
 */
export async function runAgent(
  input: RunAgentInput,
  deps: RunAgentDeps,
): Promise<{
  sessionId: string;
  runId: string;
  status: 'completed' | 'max_steps' | 'error';
  steps: number;
  finalAnswer: string;
  error?: string;
  events: AgentEvent[];
}> {
  const events: AgentEvent[] = [];
  let sessionId = input.sessionId ?? '';
  let runId = '';
  let status: 'completed' | 'max_steps' | 'error' = 'completed';
  let steps = 0;
  let finalAnswer = '';
  let error: string | undefined;

  for await (const event of runAgentStream(input, deps)) {
    events.push(event);
    if (event.type === 'session') {
      sessionId = event.sessionId;
      runId = event.runId;
    } else if (event.type === 'done') {
      status = event.status;
      steps = event.steps;
      finalAnswer = event.finalAnswer;
    } else if (event.type === 'error') {
      status = 'error';
      error = event.message;
    }
  }

  return { sessionId, runId, status, steps, finalAnswer, error, events };
}
