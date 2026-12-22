/**
 * @file src/server/openapi.ts
 * @description OpenAPI 3.1 接口规范生成与零外链交互式 `/docs` 接口调试台（对标 FastAPI `/docs`）。
 *
 * 【为什么不从公网 CDN 拉 Swagger UI / Scalar 脚本？】
 * 1. 遵循 `ponytail` 原则：零新增依赖、零外网 CDN 依赖，离线/内网环境打开 `/docs` 照样 10ms 秒开；
 * 2. 直接实时读取 `/openapi.json` 生成全部接口列表，支持在线修改 Path 参数、Query 参数和 JSON Body 并一键发请求、看响应耗时与完整报文。
 */

/**
 * 构建本服务完整的 OpenAPI 3.1 JSON 描述对象（挂载在 `GET /openapi.json`）。
 * @returns OpenAPI 3.1 规范文档对象
 */
export function buildOpenApiSpec(): Record<string, unknown> {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Personal Agent API',
      version: '0.2.0',
      description:
        '个人多引擎 Agent 底座 REST & SSE 接口文档：涵盖环境探测、单轮/整组 Trace 追踪、单工具独立调试、知识库管理与流式任务执行。',
    },
    paths: {
      '/health': {
        get: {
          tag: 'System',
          summary: '服务健康检查',
          description: '返回当前激活的模型提供方、模型名和 SQLite 数据库路径。',
          responses: { '200': { description: '服务正常' } },
        },
      },
      '/api/probe': {
        get: {
          tag: 'System',
          summary: '实时本机环境与引擎探测',
          description:
            '检测本机 codex / agy / claude / git / playwright 可用性与 GEMINI_API_KEY 配置状态。',
          responses: { '200': { description: '探测报告' } },
        },
      },
      '/api/tasks/run': {
        post: {
          tag: 'Agent',
          summary: '同步执行一次 Agent 任务（非流式）',
          description: '运行完整 Agent Loop 并一次性返回最终答案与事件列表。',
          requestExample: {
            query: '帮我检测当前环境有哪些 CLI 引擎',
            channel: 'docs',
          },
          responses: { '200': { description: '执行结果' } },
        },
      },
      '/api/tasks/stream': {
        post: {
          tag: 'Agent',
          summary: '流式执行 Agent 任务（SSE）',
          description:
            '实时推送 session / step / span / tool_call / tool_result / delta / done 事件流。',
          requestExample: {
            query: '记住：我们的接口全部使用 Zod 校验',
            channel: 'docs',
          },
          responses: { '200': { description: 'text/event-stream' } },
        },
      },
      '/api/sessions': {
        get: {
          tag: 'Trace & Sessions',
          summary: '获取历史会话列表',
          queryParams: [{ name: 'limit', default: '20', description: '返回条数上限' }],
          responses: { '200': { description: '会话数组' } },
        },
      },
      '/api/sessions/{id}/messages': {
        get: {
          tag: 'Trace & Sessions',
          summary: '获取指定会话的全部消息明细',
          pathParams: [{ name: 'id', description: '会话 ID（如 sess_xxx）' }],
          responses: { '200': { description: '会话与消息列表' } },
        },
      },
      '/api/sessions/{id}/trace': {
        get: {
          tag: 'Trace & Sessions',
          summary: '获取单个会话组下全部轮次的 Trace 痕迹',
          description:
            '按轮次聚合该会话组内所有 task_runs 与每个节点的 trace_spans（含毫秒耗时与完整输入输出）。',
          pathParams: [{ name: 'id', description: '会话 ID（如 sess_xxx）' }],
          responses: { '200': { description: '会话组全轮次 Trace' } },
        },
      },
      '/api/runs': {
        get: {
          tag: 'Trace & Sessions',
          summary: '获取最近任务执行记录',
          queryParams: [{ name: 'limit', default: '20', description: '返回条数上限' }],
          responses: { '200': { description: '任务执行记录列表' } },
        },
      },
      '/api/runs/{id}/trace': {
        get: {
          tag: 'Trace & Sessions',
          summary: '获取单轮任务（Run）的节点级 Trace 瀑布数据',
          pathParams: [{ name: 'id', description: '任务 ID（如 run_xxx）' }],
          responses: { '200': { description: '单轮 Run 与 Span 列表' } },
        },
      },
      '/api/tools': {
        get: {
          tag: 'Tools',
          summary: '列出所有已注册工具及其 JSON Schema',
          responses: { '200': { description: '工具清单' } },
        },
      },
      '/api/tools/{name}/execute': {
        post: {
          tag: 'Tools',
          summary: '绕过大模型独立执行单个工具（Tool Playground）',
          description: '直接传入工具参数执行并返回耗时与输出，不消耗模型 Token。',
          pathParams: [{ name: 'name', description: '工具名，如 probe_environment 或 search_notes' }],
          requestExample: { arguments: {} },
          responses: { '200': { description: '工具执行结果与毫秒耗时' } },
        },
      },
      '/api/notes': {
        get: {
          tag: 'Knowledge Base',
          summary: '查询或搜索个人知识库笔记',
          queryParams: [{ name: 'q', default: '', description: '可选：搜索关键词（FTS5 + 中文子串）' }],
          responses: { '200': { description: '笔记列表' } },
        },
        post: {
          tag: 'Knowledge Base',
          summary: '新增一条个人知识库笔记',
          requestExample: {
            title: '前端代码规范',
            content: '统一使用 TypeScript 严格模式与 Zod 校验接口边界',
            tags: ['frontend', 'standard'],
          },
          responses: { '201': { description: '已创建的笔记' } },
        },
      },
    },
  };
}

/**
 * 渲染零外部依赖的交互式 API 调试页面（挂载在 `GET /docs`）。
 * 风格与主工作台保持一致的 Daylight Technical Studio 视觉语言。
 *
 * @returns 完整的 `/docs` HTML 页面字符串
 */
export function renderOpenApiDocsHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Personal Agent API Explorer (/docs)</title>
  <link rel="stylesheet" href="/web/styles.css" />
  <style>
    .docs-shell { max-width: 1180px; margin: 0 auto; padding: 24px 20px 48px; }
    .docs-header { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1px solid var(--line); padding-bottom: 16px; margin-bottom: 20px; }
    .docs-grid { display: grid; grid-template-columns: 320px 1fr; gap: 20px; align-items: start; }
    @media (max-width: 860px) { .docs-grid { grid-template-columns: 1fr; } }
    .endpoint-list { display: flex; flex-direction: column; border: 1px solid var(--line); background: var(--surface); border-radius: 6px; overflow: hidden; }
    .endpoint-item { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border: none; border-bottom: 1px solid var(--line); background: transparent; text-align: left; cursor: pointer; font: inherit; color: var(--ink); }
    .endpoint-item:last-child { border-bottom: none; }
    .endpoint-item:hover { background: var(--surface-subtle); }
    .endpoint-item.active { background: #EBF2FC; color: var(--signal); font-weight: 600; }
    .method-pill { font-family: var(--mono); font-size: 11px; font-weight: 600; padding: 2px 6px; border-radius: 4px; min-width: 44px; text-align: center; }
    .method-GET { background: #E3F3EB; color: var(--ok); }
    .method-POST { background: #E5EEFC; color: var(--signal); }
    .docs-tester { background: var(--surface); border: 1px solid var(--line); border-radius: 6px; padding: 18px; }
    .docs-tester textarea { width: 100%; min-height: 120px; font-family: var(--mono); font-size: 13px; padding: 10px; border: 1px solid var(--line); border-radius: 4px; background: var(--canvas); color: var(--ink); }
    .docs-response { margin-top: 16px; background: var(--canvas); border: 1px solid var(--line); border-radius: 4px; padding: 12px; font-family: var(--mono); font-size: 12.5px; white-space: pre-wrap; word-break: break-word; max-height: 440px; overflow: auto; }
    .param-row { display: grid; grid-template-columns: 140px 1fr; gap: 10px; align-items: center; margin-bottom: 8px; }
    .param-row input { padding: 7px 10px; border: 1px solid var(--line); border-radius: 4px; font-family: var(--mono); font-size: 13px; background: var(--canvas); color: var(--ink); }
  </style>
</head>
<body>
  <div class="docs-shell">
    <div class="docs-header">
      <div>
        <h1 style="margin:0;font-size:20px;">Personal Agent API 调试台</h1>
        <p style="margin:4px 0 0;color:var(--ink-muted);font-size:13px;">实时加载 <code>/openapi.json</code>，支持直接测试全部 REST 与 SSE 接口</p>
      </div>
      <div style="display:flex;gap:12px;align-items:center;">
        <a href="/openapi.json" target="_blank" class="btn btn-secondary">下载 OpenAPI JSON</a>
        <a href="/" class="btn btn-primary">返回 Agent 工作台</a>
      </div>
    </div>

    <div class="docs-grid">
      <div id="endpoint-list" class="endpoint-list"></div>
      <div id="tester" class="docs-tester">正在加载接口规范...</div>
    </div>
  </div>

  <script>
    let endpoints = [];
    let selectedIndex = 0;

    async function init() {
      const spec = await fetch('/openapi.json').then(r => r.json());
      endpoints = [];
      for (const [path, methods] of Object.entries(spec.paths || {})) {
        for (const [method, meta] of Object.entries(methods)) {
          endpoints.push({ path, method: method.toUpperCase(), meta });
        }
      }
      renderList();
      renderTester();
    }

    function renderList() {
      const el = document.getElementById('endpoint-list');
      el.innerHTML = endpoints.map((ep, idx) =>
        '<button type="button" class="endpoint-item ' + (idx === selectedIndex ? 'active' : '') + '" data-idx="' + idx + '">' +
        '<span class="method-pill method-' + ep.method + '">' + ep.method + '</span>' +
        '<span style="font-family:var(--mono);font-size:12.5px;overflow:hidden;text-overflow:ellipsis;">' + ep.path + '</span>' +
        '</button>'
      ).join('');
      el.querySelectorAll('.endpoint-item').forEach(btn => {
        btn.addEventListener('click', () => {
          selectedIndex = Number(btn.dataset.idx);
          renderList();
          renderTester();
        });
      });
    }

    function renderTester() {
      const ep = endpoints[selectedIndex];
      if (!ep) return;
      const pathParams = ep.meta.pathParams || [];
      const queryParams = ep.meta.queryParams || [];
      const hasBody = ep.method === 'POST';

      const paramsHtml = [
        ...pathParams.map(p =>
          '<div class="param-row"><label style="font-family:var(--mono);font-size:12.5px;">{' + p.name + '}</label><input data-kind="path" data-name="' + p.name + '" placeholder="' + (p.description || '') + '" /></div>'
        ),
        ...queryParams.map(p =>
          '<div class="param-row"><label style="font-family:var(--mono);font-size:12.5px;">?' + p.name + '</label><input data-kind="query" data-name="' + p.name + '" value="' + (p.default || '') + '" placeholder="' + (p.description || '') + '" /></div>'
        )
      ].join('');

      document.getElementById('tester').innerHTML =
        '<div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;">' +
        '<span class="method-pill method-' + ep.method + '">' + ep.method + '</span>' +
        '<code style="font-size:15px;font-weight:600;">' + ep.path + '</code>' +
        '</div>' +
        '<p style="margin:0 0 14px;color:var(--ink-muted);font-size:13.5px;">' + (ep.meta.summary || '') + (ep.meta.description ? ' — ' + ep.meta.description : '') + '</p>' +
        (paramsHtml ? '<div style="margin-bottom:14px;">' + paramsHtml + '</div>' : '') +
        (hasBody ? '<div style="margin-bottom:12px;"><label style="display:block;font-size:12.5px;color:var(--ink-muted);margin-bottom:6px;">JSON Request Body</label><textarea id="req-body">' + JSON.stringify(ep.meta.requestExample || {}, null, 2) + '</textarea></div>' : '') +
        '<button id="send-req-btn" type="button" class="btn btn-primary">发送请求</button>' +
        '<div id="resp-meta" style="margin-top:12px;font-size:12.5px;color:var(--ink-muted);font-family:var(--mono);"></div>' +
        '<pre id="resp-box" class="docs-response">点击“发送请求”查看实时返回结果。</pre>';

      document.getElementById('send-req-btn').addEventListener('click', sendCurrent);
    }

    async function sendCurrent() {
      const ep = endpoints[selectedIndex];
      const box = document.getElementById('resp-box');
      const meta = document.getElementById('resp-meta');
      let url = ep.path;

      document.querySelectorAll('#tester input[data-kind="path"]').forEach(input => {
        url = url.replace('{' + input.dataset.name + '}', encodeURIComponent(input.value.trim()));
      });

      const q = new URLSearchParams();
      document.querySelectorAll('#tester input[data-kind="query"]').forEach(input => {
        if (input.value.trim()) q.set(input.dataset.name, input.value.trim());
      });
      if (q.toString()) url += '?' + q.toString();

      const init = { method: ep.method, headers: {} };
      if (ep.method === 'POST') {
        init.headers['Content-Type'] = 'application/json';
        init.body = document.getElementById('req-body').value;
      }

      const t0 = performance.now();
      meta.textContent = 'Requesting ' + ep.method + ' ' + url + ' ...';
      box.textContent = '';

      try {
        const res = await fetch(url, init);
        const text = await res.text();
        const ms = Math.round(performance.now() - t0);
        meta.textContent = 'HTTP ' + res.status + '  |  ' + ms + ' ms  |  ' + (res.headers.get('content-type') || '');
        try {
          box.textContent = JSON.stringify(JSON.parse(text), null, 2);
        } catch {
          box.textContent = text;
        }
      } catch (err) {
        meta.textContent = 'Request failed';
        box.textContent = String(err);
      }
    }

    init();
  </script>
</body>
</html>`;
}
