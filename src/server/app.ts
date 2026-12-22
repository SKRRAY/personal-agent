import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { runAgent, runAgentStream } from '../core/loop.js';
import { probeEnvironment } from '../probe/environment.js';
import type { PersonalAgentRuntime } from '../runtime.js';
import { renderConsoleHtml } from './ui.js';

const taskRequestSchema = z.object({
  query: z.string().min(1, 'query is required'),
  sessionId: z.string().min(1).optional(),
  channel: z.string().min(1).optional().default('http'),
  maxSteps: z.number().int().min(1).max(30).optional(),
});

const noteCreateSchema = z.object({
  title: z.string().min(1).max(200),
  content: z.string().min(1),
  tags: z.array(z.string()).optional().default([]),
  source: z.string().optional().default('api'),
});

/**
 * Builds the Hono HTTP application.
 * Kept pure (accepts runtime as dependency) so tests can mount it cleanly without binding ports.
 */
export function createApp(runtime: PersonalAgentRuntime): Hono {
  const app = new Hono();

  app.use('/api/*', cors());

  app.get('/', (c) => c.html(renderConsoleHtml()));

  app.get('/health', (c) =>
    c.json({
      ok: true,
      provider: runtime.provider.name,
      model: runtime.provider.model,
      databasePath: runtime.config.databasePath,
      timestamp: new Date().toISOString(),
    }),
  );

  app.get('/api/probe', async (c) => {
    const report = await probeEnvironment();
    return c.json(report);
  });

  app.get('/api/sessions', (c) => {
    const limit = Number(c.req.query('limit') ?? 20);
    const sessions = runtime.repo.listSessions(
      Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 100) : 20,
    );
    return c.json({ sessions });
  });

  app.get('/api/sessions/:id/messages', (c) => {
    const id = c.req.param('id');
    const session = runtime.repo.getSession(id);
    if (!session) {
      return c.json({ error: `Session not found: ${id}` }, 404);
    }
    const messages = runtime.repo.listMessages(id, 100);
    return c.json({ session, messages });
  });

  app.get('/api/runs', (c) => {
    const limit = Number(c.req.query('limit') ?? 20);
    const runs = runtime.repo.listTaskRuns(
      Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 100) : 20,
    );
    return c.json({ runs });
  });

  app.get('/api/notes', (c) => {
    const q = c.req.query('q');
    const notes = q
      ? runtime.repo.searchNotes(q, 20)
      : runtime.repo.listNotes(20);
    return c.json({ notes });
  });

  app.post('/api/notes', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = noteCreateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: 'Invalid note payload', issues: parsed.error.issues },
        400,
      );
    }
    const note = runtime.repo.saveNote(parsed.data);
    return c.json({ note }, 201);
  });

  // Non-streaming JSON task execution (ideal for simple webhooks / bot integrations)
  app.post('/api/tasks/run', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = taskRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: 'Invalid task payload', issues: parsed.error.issues },
        400,
      );
    }

    const result = await runAgent(parsed.data, {
      repo: runtime.repo,
      provider: runtime.provider,
      tools: runtime.tools,
      workspaceRoot: runtime.config.workspaceRoot,
      defaultMaxSteps: runtime.config.agentMaxSteps,
    });

    return c.json(result, result.status === 'error' ? 500 : 200);
  });

  // True Server-Sent Events (SSE) streaming endpoint
  app.post('/api/tasks/stream', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = taskRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: 'Invalid task payload', issues: parsed.error.issues },
        400,
      );
    }

    return streamSSE(c, async (stream) => {
      const eventStream = runAgentStream(parsed.data, {
        repo: runtime.repo,
        provider: runtime.provider,
        tools: runtime.tools,
        workspaceRoot: runtime.config.workspaceRoot,
        defaultMaxSteps: runtime.config.agentMaxSteps,
      });

      for await (const event of eventStream) {
        await stream.writeSSE({
          event: event.type,
          data: JSON.stringify(event),
        });
      }
    });
  });

  return app;
}
