/**
 * @file src/server/app.ts
 * @description Hono HTTP & SSE 后端应用：统一暴露前端工作台静态资源、OpenAPI `/docs` 调试台、
 *              单轮/整组 Trace 查询、单工具独立执行、个人知识库与 SSE 流式任务接口。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { runAgent, runAgentStream } from '../core/loop.js';
import { probeEnvironment } from '../probe/environment.js';
import type { PersonalAgentRuntime } from '../runtime.js';
import { buildOpenApiSpec, renderOpenApiDocsHtml } from './openapi.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** 前端工作台静态资源目录（开发期在 src/web，编译后随 build 脚本拷贝至 dist/web） */
const WEB_DIR = path.resolve(__dirname, '..', 'web');

/** 常见前端静态资源 MIME 映射表（零额外依赖） */
const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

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

const toolExecuteSchema = z.object({
  arguments: z.record(z.unknown()).optional().default({}),
});

/**
 * 安全读取 `src/web/` 下的单个静态文件，防止 `../` 路径穿越。
 * @param filename 请求的纯文件名（如 `styles.css`、`app.js`）
 * @returns 文件文本与 Content-Type，不存在或非法时返回 `null`
 */
function readWebAsset(
  filename: string,
): { body: string; contentType: string } | null {
  // 只允许单层文件名，彻底杜绝路径穿越
  if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
    return null;
  }
  const fullPath = path.join(WEB_DIR, filename);
  if (!fs.existsSync(fullPath)) {
    return null;
  }
  const ext = path.extname(filename).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  return { body: fs.readFileSync(fullPath, 'utf8'), contentType };
}

/**
 * 构建 Hono HTTP 后端应用。
 *
 * 【为什么选 Hono 而不是传统 Express？】
 * 1. 基于 Web 标准 Request / Response（前端同学非常熟悉 `fetch` API，零心智负担）；
 * 2. 原生内置 `streamSSE` 辅助函数，写流式接口（Server-Sent Events）只需要 10 行代码；
 * 3. `createApp(runtime)` 是纯函数：不绑定真实端口，所以自动化测试里可以随手实例化跑完就销毁。
 *
 * @param runtime 由 `createRuntime()` 装配好的运行时对象
 * @returns 可挂载到 Node Server 或直接用于测试的 Hono 实例
 */
export function createApp(runtime: PersonalAgentRuntime): Hono {
  const app = new Hono();

  // 给所有 `/api/*` 接口开启 CORS，方便未来独立前端项目跨域直连
  app.use('/api/*', cors());

  // 1. 根路径直接返回 Personal Agent Workbench 前端工作台
  app.get('/', (c) => {
    const asset = readWebAsset('index.html');
    if (!asset) {
      return c.text('Web workbench assets not found.', 500);
    }
    return c.body(asset.body, 200, { 'Content-Type': asset.contentType });
  });

  // 2. 工作台静态资源（CSS / JS）
  app.get('/web/:file', (c) => {
    const asset = readWebAsset(c.req.param('file'));
    if (!asset) {
      return c.json({ error: 'Asset not found' }, 404);
    }
    return c.body(asset.body, 200, { 'Content-Type': asset.contentType });
  });

  // 3. OpenAPI 3.1 规范 JSON 与零外链交互式 `/docs` 接口调试台（对标 FastAPI `/docs`）
  app.get('/openapi.json', (c) => c.json(buildOpenApiSpec()));
  app.get('/docs', (c) => c.html(renderOpenApiDocsHtml()));

  // 4. 健康检查接口：以后部署到云端或监控探活时使用
  app.get('/health', (c) =>
    c.json({
      ok: true,
      provider: runtime.provider.name,
      model: runtime.provider.model,
      databasePath: runtime.config.databasePath,
      timestamp: new Date().toISOString(),
    }),
  );

  // 5. 实时环境探测接口：检查本机 Codex / AGY / Claude / Git / Playwright / API Key
  app.get('/api/probe', async (c) => {
    const report = await probeEnvironment();
    return c.json(report);
  });

  // 6. 会话列表、会话消息明细、以及【单个会话组全轮次 Trace】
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

  /**
   * 查询单个会话组（Session Group）下的全部轮次执行痕迹：
   * 返回会话元信息 + 按轮次排列的 `runs` + 每个节点精确耗时和完整输入输出的 `spans`。
   */
  app.get('/api/sessions/:id/trace', (c) => {
    const id = c.req.param('id');
    const session = runtime.repo.getSession(id);
    if (!session) {
      return c.json({ error: `Session not found: ${id}` }, 404);
    }
    const runs = runtime.repo.listTaskRunsBySession(id);
    const spans = runtime.repo.listSpansBySession(id);
    return c.json({ session, runs, spans });
  });

  // 7. 最近任务执行列表 & 【单轮 Run 节点级 Trace 详情】
  app.get('/api/runs', (c) => {
    const limit = Number(c.req.query('limit') ?? 20);
    const runs = runtime.repo.listTaskRuns(
      Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 100) : 20,
    );
    return c.json({ runs });
  });

  app.get('/api/runs/:id/trace', (c) => {
    const id = c.req.param('id');
    const run = runtime.repo.getTaskRun(id);
    if (!run) {
      return c.json({ error: `Run not found: ${id}` }, 404);
    }
    const spans = runtime.repo.listSpansByRun(id);
    return c.json({ run, spans });
  });

  // 8. 工具清单与【单工具独立调试接口（Mastra-style Tool Playground，不消耗模型 Token）】
  app.get('/api/tools', (c) => {
    return c.json({ tools: runtime.tools.listSchemas() });
  });

  app.post('/api/tools/:name/execute', async (c) => {
    const name = c.req.param('name');
    if (!runtime.tools.has(name)) {
      return c.json({ error: `Unknown tool: ${name}` }, 404);
    }
    const body = await c.req.json().catch(() => ({}));
    const parsed = toolExecuteSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: 'Invalid tool execute payload', issues: parsed.error.issues },
        400,
      );
    }

    const startedAtMs = Date.now();
    const execution = await runtime.tools.execute(name, parsed.data.arguments, {
      workspaceRoot: runtime.config.workspaceRoot,
    });
    const durationMs = Math.max(0, Date.now() - startedAtMs);

    return c.json({
      name,
      ok: execution.ok,
      durationMs,
      output: execution.output,
    });
  });

  // 9. 个人知识库列表 / 混合检索 / 新增笔记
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

  // 10. 非流式同步任务接口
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

  // 11. 流式任务接口（Server-Sent Events / SSE）：实时推送 step / span / tool_call / tool_result / delta / done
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
