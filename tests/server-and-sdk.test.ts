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

  it('serves health, debug console HTML, probe, and notes API via SDK', async () => {
    const htmlRes = await fetch(baseUrl);
    expect(htmlRes.status).toBe(200);
    expect(await htmlRes.text()).toContain('Personal Agent — Phase 1 Console');

    const health = await sdk.health();
    expect(health.ok).toBe(true);
    expect(health.provider).toBe('mock');

    const probe = await sdk.probe();
    expect(probe.cliEngines.length).toBeGreaterThanOrEqual(4);

    const saved = await sdk.saveNote({
      title: 'TRD Template',
      content: 'Every TRD must include Scope, API Contract, DB Schema, and E2E Verification.',
      tags: ['trd', 'engineering'],
    });
    expect(saved.id).toBeGreaterThan(0);

    const found = await sdk.searchNotes('TRD');
    expect(found.some((n) => n.id === saved.id)).toBe(true);
  });

  it('streams AgentEvents over real SSE via PersonalAgentClient.streamTask', async () => {
    const events: AgentEvent[] = [];
    for await (const event of sdk.streamTask({
      query: '帮我检测当前环境有哪些 CLI 引擎',
    })) {
      events.push(event);
    }

    const types = events.map((e) => e.type);
    expect(types).toContain('session');
    expect(types).toContain('step');
    expect(types).toContain('tool_call');
    expect(types).toContain('tool_result');
    expect(types).toContain('delta');
    expect(types[types.length - 1]).toBe('done');

    const sessions = await sdk.listSessions();
    expect(sessions.length).toBeGreaterThanOrEqual(1);

    const runs = await sdk.listRuns();
    expect(runs[0]?.status).toBe('completed');
  });
});
