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

function chunkText(text: string, chunkSize = 24): string[] {
  if (!text) return [];
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += chunkSize) {
    chunks.push(text.slice(i, i + chunkSize));
  }
  return chunks;
}

/**
 * The transparent native Agent `while`-loop.
 *
 * Notice there is zero framework magic here — every step is explicit:
 * 1. Load or create a SQLite session & record the user's message.
 * 2. Enter `while (step < maxSteps)`:
 *    a. Ask the LLM provider for the next turn given message history + tool schemas.
 *    b. If the LLM returned NO tool calls -> persist final assistant reply, emit delta + done, exit.
 *    c. If the LLM requested tool calls -> validate & execute each tool, persist tool results, loop again.
 * 3. Guard against runaway loops with `maxSteps` and persist run telemetry in `task_runs`.
 */
export async function* runAgentStream(
  input: RunAgentInput,
  deps: RunAgentDeps,
): AsyncGenerator<AgentEvent, void, void> {
  const maxSteps = input.maxSteps ?? deps.defaultMaxSteps;
  const systemPrompt = input.systemPrompt ?? DEFAULT_SYSTEM_PROMPT;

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

  deps.repo.addMessage({
    sessionId: session.id,
    role: 'user',
    content: input.query,
  });

  const startedAtMs = Date.now();
  const run = deps.repo.createTaskRun({
    sessionId: session.id,
    query: input.query,
    provider: deps.provider.name,
    model: deps.provider.model,
  });

  yield {
    type: 'session',
    sessionId: session.id,
    runId: run.id,
    provider: deps.provider.name,
    model: deps.provider.model,
  };

  const messages = hydrateHistory(deps.repo.listMessages(session.id, 60));
  const toolSchemas = deps.tools.listSchemas();

  let step = 0;

  try {
    while (step < maxSteps) {
      step += 1;
      yield { type: 'step', step, maxSteps };

      const response = await deps.provider.complete({
        systemPrompt,
        messages,
        tools: toolSchemas,
      });

      // Case 1: No tool calls -> final answer reached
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

      // Case 2: Model requested one or more tool calls
      if (response.text) {
        yield { type: 'thought', step, text: response.text };
      }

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

      for (const call of response.toolCalls) {
        yield {
          type: 'tool_call',
          step,
          callId: call.id,
          name: call.name,
          arguments: call.arguments,
        };

        const execution = await deps.tools.execute(call.name, call.arguments, {
          workspaceRoot: deps.workspaceRoot,
        });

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

    // Safety guard triggered: maxSteps exceeded without final answer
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
 * Convenience wrapper that collects the full event stream into a single summary result.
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
