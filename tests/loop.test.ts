import { describe, expect, it } from 'vitest';
import { runAgent } from '../src/core/loop.js';
import type { LLMProvider } from '../src/providers/types.js';
import { createRuntime } from '../src/runtime.js';

describe('Native Agent Loop', () => {
  it('executes tool calls, persists history, and completes cleanly', async () => {
    const runtime = createRuntime({
      config: { databasePath: ':memory:', llmProvider: 'mock' },
    });

    try {
      const result = await runAgent(
        { query: '记住：我们的前端项目统一使用 pnpm 和 TypeScript' },
        {
          repo: runtime.repo,
          provider: runtime.provider,
          tools: runtime.tools,
          workspaceRoot: runtime.config.workspaceRoot,
          defaultMaxSteps: 6,
        },
      );

      expect(result.status).toBe('completed');
      expect(result.steps).toBe(2);
      expect(result.events.some((e) => e.type === 'tool_call' && e.name === 'save_note')).toBe(true);
      expect(result.events.some((e) => e.type === 'tool_result' && e.ok)).toBe(true);
      expect(result.events.filter((e) => e.type === 'span')).toHaveLength(3);

      const spans = runtime.repo.listSpansByRun(result.runId);
      expect(spans.map((s) => s.kind)).toEqual(['llm', 'tool', 'llm']);
      expect(spans[1]?.name).toBe('save_note');
      expect(spans[1]?.status).toBe('ok');

      const savedNotes = runtime.repo.searchNotes('pnpm');
      expect(savedNotes).toHaveLength(1);

      const storedMessages = runtime.repo.listMessages(result.sessionId);
      expect(storedMessages.map((m) => m.role)).toEqual([
        'user',
        'assistant',
        'tool',
        'assistant',
      ]);
    } finally {
      runtime.close();
    }
  });

  it('stops safely when maxSteps is reached to prevent infinite loops', async () => {
    const loopingProvider: LLMProvider = {
      name: 'loop-test',
      model: 'infinite-tool-caller',
      async complete() {
        return {
          text: 'Calling probe again',
          toolCalls: [
            { id: 'call_loop', name: 'probe_environment', arguments: {} },
          ],
        };
      },
    };

    const runtime = createRuntime({
      config: { databasePath: ':memory:', llmProvider: 'mock' },
      provider: loopingProvider,
    });

    try {
      const result = await runAgent(
        { query: 'trigger loop', maxSteps: 2 },
        {
          repo: runtime.repo,
          provider: runtime.provider,
          tools: runtime.tools,
          workspaceRoot: runtime.config.workspaceRoot,
          defaultMaxSteps: 2,
        },
      );

      expect(result.status).toBe('max_steps');
      expect(result.steps).toBe(2);

      const runs = runtime.repo.listTaskRuns(1);
      expect(runs[0]?.status).toBe('max_steps');
    } finally {
      runtime.close();
    }
  });

  it('traps invalid tool arguments cleanly and feeds error back to the loop', async () => {
    let turn = 0;
    const badArgsProvider: LLMProvider = {
      name: 'bad-args-test',
      model: 'test-model',
      async complete({ messages }) {
        turn += 1;
        if (turn === 1) {
          return {
            text: '',
            toolCalls: [
              { id: 'call_bad', name: 'save_note', arguments: { title: '' } },
            ],
          };
        }
        const last = messages[messages.length - 1];
        return {
          text: `Recovered from tool error: ${last?.content}`,
          toolCalls: [],
        };
      },
    };

    const runtime = createRuntime({
      config: { databasePath: ':memory:', llmProvider: 'mock' },
      provider: badArgsProvider,
    });

    try {
      const result = await runAgent(
        { query: 'test validation recovery' },
        {
          repo: runtime.repo,
          provider: runtime.provider,
          tools: runtime.tools,
          workspaceRoot: runtime.config.workspaceRoot,
          defaultMaxSteps: 4,
        },
      );

      expect(result.status).toBe('completed');
      expect(result.finalAnswer).toContain('Invalid tool arguments');
    } finally {
      runtime.close();
    }
  });
});
