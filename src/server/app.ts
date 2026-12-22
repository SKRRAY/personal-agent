import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { runAgent, runAgentStream } from '../core/loop.js';
import { probeEnvironment } from '../probe/environment.js';
import type { PersonalAgentRuntime } from '../runtime.js';
import { renderConsoleHtml } from './ui.js';

/** 入参校验 Schema：所有来自外部的 HTTP POST 请求体都必须先过 Zod */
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
 * 构建 Hono HTTP 后端应用。
 *
 * 【为什么选 Hono 而不是传统 Express？】
 * 1. 基于 Web 标准 Request / Response（前端同学非常熟悉 `fetch` API，零心智负担）；
 * 2. 原生内置 `streamSSE` 辅助函数，写流式接口（Server-Sent Events）只需要 10 行代码；
 * 3. `createApp(runtime)` 是纯函数：不绑定真实端口，所以自动化测试里可以随手实例化跑完就销毁。
 */
export function createApp(runtime: PersonalAgentRuntime): Hono {
  const app = new Hono();

  // 给所有 `/api/*` 接口开启 CORS，方便你以后用独立前端项目（例如 localhost:5173）跨域直连调后端
  app.use('/api/*', cors());

  // 访问根路径直接打开零构建的实时调试台（方便一眼看到探针状态和 SSE 推流过程）
  app.get('/', (c) => c.html(renderConsoleHtml()));

  // 健康检查接口：以后部署到云端或监控探活时使用
  app.get('/health', (c) =>
    c.json({
      ok: true,
      provider: runtime.provider.name,
      model: runtime.provider.model,
      databasePath: runtime.config.databasePath,
      timestamp: new Date().toISOString(),
    }),
  );

  // 实时环境探测接口：检查本机 Codex / AGY / Git / Playwright / API Key
  app.get('/api/probe', async (c) => {
    const report = await probeEnvironment();
    return c.json(report);
  });

  // 查询历史会话列表
  app.get('/api/sessions', (c) => {
    const limit = Number(c.req.query('limit') ?? 20);
    const sessions = runtime.repo.listSessions(
      Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 100) : 20,
    );
    return c.json({ sessions });
  });

  // 查询指定会话下的全部消息记录（含工具调用和返回结果）
  app.get('/api/sessions/:id/messages', (c) => {
    const id = c.req.param('id');
    const session = runtime.repo.getSession(id);
    if (!session) {
      return c.json({ error: `Session not found: ${id}` }, 404);
    }
    const messages = runtime.repo.listMessages(id, 100);
    return c.json({ session, messages });
  });

  // 查询最近的任务执行审计日志（用于观察耗时、步数与失败原因）
  app.get('/api/runs', (c) => {
    const limit = Number(c.req.query('limit') ?? 20);
    const runs = runtime.repo.listTaskRuns(
      Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 100) : 20,
    );
    return c.json({ runs });
  });

  // 个人知识库列表 / 关键词搜索（传入 `?q=关键词` 即触发混合搜索）
  app.get('/api/notes', (c) => {
    const q = c.req.query('q');
    const notes = q
      ? runtime.repo.searchNotes(q, 20)
      : runtime.repo.listNotes(20);
    return c.json({ notes });
  });

  // 新增一条个人知识库笔记（HTTP 201 Created）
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

  // 非流式同步接口：等整个 Agent 循环跑完再一次性返回完整 JSON（适合飞书/企微 Webhook 或简单脚本）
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

  /**
   * 真正的流式接口（Server-Sent Events / SSE）：
   * 响应头自动设为 `Content-Type: text/event-stream`，连接保持打开，
   * 每当 `runAgentStream` 内部 `yield` 一个新事件（step / thought / tool_call / tool_result / delta / done），
   * 就立刻以标准 SSE 帧 `event: <类型>\ndata: <JSON>\n\n` 推送给浏览器或 SDK。
   */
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
