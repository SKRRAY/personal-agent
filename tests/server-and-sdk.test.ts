import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentEvent } from '../src/core/types.js';
import { createRuntime, type PersonalAgentRuntime } from '../src/runtime.js';
import { PersonalAgentClient } from '../src/sdk/client.js';
import { createApp } from '../src/server/app.js';

describe('HTTP/SSE Server & PersonalAgentClient SDK (End-to-End)', () => {
  let runtime: PersonalAgentRuntime;
  let server: ReturnType<typeof serve>;
  let baseUrl: string;
  let sdk: PersonalAgentClient;

  beforeAll(async () => {
    runtime = createRuntime({
      config: { databasePath: ':memory:', llmProvider: 'mock' },
    });
    const app = createApp(runtime);

    await new Promise<void>((resolve) => {
      server = serve(
        { fetch: app.fetch, hostname: '127.0.0.1', port: 0 },
        (info: AddressInfo) => {
          baseUrl = `http://127.0.0.1:${info.port}`;
          resolve();
        },
      );
    });

    sdk = new PersonalAgentClient({ baseUrl });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    runtime.close();
  });

  it('serves Workbench HTML/assets, OpenAPI /docs, health, probe, tools, and notes via SDK', async () => {
    const htmlRes = await fetch(baseUrl);
    expect(htmlRes.status).toBe(200);
    expect(await htmlRes.text()).toContain('Personal Agent Workbench');

    const cssRes = await fetch(`${baseUrl}/web/styles.css`);
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get('content-type')).toContain('text/css');

    const docsRes = await fetch(`${baseUrl}/docs`);
    expect(docsRes.status).toBe(200);
    expect(await docsRes.text()).toContain('Personal Agent API');

    const specRes = await fetch(`${baseUrl}/openapi.json`);
    expect(specRes.status).toBe(200);
    const spec = (await specRes.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.paths).toHaveProperty('/api/sessions/{id}/trace');

    const health = await sdk.health();
    expect(health.ok).toBe(true);
    expect(health.provider).toBe('mock');

    const probe = await sdk.probe();
    expect(probe.cliEngines.length).toBeGreaterThanOrEqual(4);

    // Standalone Tool Playground (zero LLM calls)
    const tools = await sdk.listTools();
    expect(tools.map((t) => t.name)).toContain('probe_environment');

    const toolResult = await sdk.executeTool('list_workspace_files', { dir: '.' });
    expect(toolResult.ok).toBe(true);
    expect(toolResult.output).toContain('package.json');

    const saved = await sdk.saveNote({
      title: 'TRD Template',
      content: 'Every TRD must include Scope, API Contract, DB Schema, and E2E Verification.',
      tags: ['trd', 'engineering'],
    });
    expect(saved.id).toBeGreaterThan(0);

    const found = await sdk.searchNotes('TRD');
    expect(found.some((n) => n.id === saved.id)).toBe(true);
  });

  it('streams AgentEvents with live spans and supports single-turn & multi-turn session-group trace queries', async () => {
    const turn1Events: AgentEvent[] = [];
    for await (const event of sdk.streamTask({
      query: '帮我检测当前环境有哪些 CLI 引擎',
    })) {
      turn1Events.push(event);
    }

    const types = turn1Events.map((e) => e.type);
    expect(types).toContain('session');
    expect(types).toContain('step');
    expect(types).toContain('span');
    expect(types).toContain('tool_call');
    expect(types).toContain('tool_result');
    expect(types).toContain('delta');
    expect(types[types.length - 1]).toBe('done');

    const sessionEvt = turn1Events.find((e) => e.type === 'session');
    expect(sessionEvt?.type).toBe('session');
    if (sessionEvt?.type !== 'session') return;

    // Second turn inside the SAME session group
    const turn2 = await sdk.runTask({
      sessionId: sessionEvt.sessionId,
      query: '记住：接口文档统一在 /docs 查看',
    });
    expect(turn2.status).toBe('completed');

    // Single-turn trace query
    const runTrace = await sdk.getRunTrace(sessionEvt.runId);
    expect(runTrace.run.id).toBe(sessionEvt.runId);
    expect(runTrace.spans.map((s) => s.kind)).toEqual(['llm', 'tool', 'llm']);

    // Session-group multi-turn trace query
    const sessionTrace = await sdk.getSessionTrace(sessionEvt.sessionId);
    expect(sessionTrace.session.id).toBe(sessionEvt.sessionId);
    expect(sessionTrace.runs).toHaveLength(2);
    expect(sessionTrace.spans.length).toBeGreaterThanOrEqual(6);

    const sessions = await sdk.listSessions();
    expect(sessions.length).toBeGreaterThanOrEqual(1);

    const runs = await sdk.listRuns();
    expect(runs[0]?.status).toBe('completed');
  });
});
