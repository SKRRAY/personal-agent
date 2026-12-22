/**
 * @file src/server/ui.ts
 * @description 零构建的内置轻量调试页面（挂载在后端根路径 `GET /`）。
 *
 * 【为什么 Phase 1 先内置一个零构建单页 HTML？】
 * 1. 启动 `pnpm dev` 打开 `http://127.0.0.1:3456` 就能直观看到三件事：
 *    - 左上：调用 `GET /api/probe` 实时展示本机 Codex / AGY / Git / Playwright / Gemini 状态；
 *    - 左下：调用 `GET /api/notes` 展示 SQLite 知识库中已落盘的笔记；
 *    - 右侧：通过原生 `fetch` POST `/api/tasks/stream` 消费真实 SSE 流，逐帧可视化每一步工具调用与回复。
 * 2. 零构建步骤（不需要先搭 Vite/Webpack）让 Phase 1 保持极简；
 *    后续当你需要更强的 Agent 调试台（如 Swagger/Scalar API 文档、时间轴瀑布图、双模型并排对比），
 *    可以直接独立出 `apps/web`（React + Vite）对接同一套 `/api/*` 接口。
 *
 * @returns 完整的单页调试台 HTML 字符串
 */
export function renderConsoleHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Personal Agent — Phase 1 Console</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0b0f17;
      --panel: #131a26;
      --border: #243044;
      --text: #e6edf7;
      --muted: #8b9bb4;
      --accent: #4f8cff;
      --ok: #22c55e;
      --warn: #f59e0b;
      --err: #ef4444;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    header {
      padding: 16px 24px;
      border-bottom: 1px solid var(--border);
      display: flex;
      justify-content: space-between;
      align-items: center;
      background: var(--panel);
    }
    header h1 { margin: 0; font-size: 18px; letter-spacing: 0.2px; }
    header span { color: var(--muted); font-size: 13px; }
    main {
      max-width: 1200px;
      margin: 0 auto;
      padding: 20px;
      display: grid;
      grid-template-columns: 340px 1fr;
      gap: 20px;
    }
    @media (max-width: 900px) {
      main { grid-template-columns: 1fr; }
    }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 16px;
    }
    .card h2 {
      margin: 0 0 12px;
      font-size: 14px;
      text-transform: uppercase;
      letter-spacing: 0.6px;
      color: var(--muted);
    }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
    }
    .badge.ok { background: rgba(34, 197, 94, 0.16); color: var(--ok); }
    .badge.off { background: rgba(139, 155, 180, 0.15); color: var(--muted); }
    .engine-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 8px 0;
      border-bottom: 1px solid rgba(36, 48, 68, 0.6);
      font-size: 13px;
    }
    .engine-row:last-child { border-bottom: none; }
    .engine-meta { color: var(--muted); font-size: 12px; }
    .stack { display: flex; flex-direction: column; gap: 16px; }
    .stream-box {
      min-height: 360px;
      max-height: 520px;
      overflow-y: auto;
      background: #080c12;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 14px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 13px;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .event-tag {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 4px;
      font-size: 11px;
      margin-right: 6px;
      background: rgba(79, 140, 255, 0.2);
      color: #93c5fd;
    }
    .event-line { margin-bottom: 10px; }
    form { display: flex; gap: 10px; margin-top: 12px; }
    input[type="text"] {
      flex: 1;
      background: #080c12;
      border: 1px solid var(--border);
      border-radius: 8px;
      color: var(--text);
      padding: 10px 12px;
      font-size: 14px;
    }
    button {
      background: var(--accent);
      color: #fff;
      border: none;
      border-radius: 8px;
      padding: 10px 16px;
      font-weight: 600;
      cursor: pointer;
    }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    .chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
    .chip {
      background: #1a2436;
      border: 1px solid var(--border);
      color: var(--text);
      font-size: 12px;
      padding: 5px 10px;
      border-radius: 999px;
      cursor: pointer;
    }
    .chip:hover { border-color: var(--accent); }
  </style>
</head>
<body>
  <header>
    <h1>Personal Agent — Phase 1 Console</h1>
    <span id="health-label">Connecting...</span>
  </header>
  <main>
    <div class="stack">
      <section class="card">
        <h2>Live Environment Probe</h2>
        <div id="probe-list">Loading...</div>
      </section>
      <section class="card">
        <h2>Personal Notes (SQLite FTS5)</h2>
        <div id="notes-list" class="engine-meta">Loading...</div>
      </section>
    </div>

    <section class="card">
      <h2>SSE Task Stream (POST /api/tasks/stream)</h2>
      <div id="stream-output" class="stream-box">Ready. Send a query below to watch the native Agent while-loop stream events in real time.</div>
      <div class="chips">
        <button class="chip" type="button" data-q="帮我检测当前环境有哪些 CLI 引擎">检测本机引擎</button>
        <button class="chip" type="button" data-q="记住：我们的前端项目统一使用 pnpm 和 TypeScript">写入个人笔记</button>
        <button class="chip" type="button" data-q="搜索笔记 TypeScript">检索知识库</button>
        <button class="chip" type="button" data-q="看看当前代码仓的目录文件">检查工作区文件</button>
      </div>
      <form id="query-form">
        <input id="query-input" type="text" placeholder="输入一句话任务，观察 Agent Loop + 工具调用 + SSE 流..." required />
        <button id="send-btn" type="submit">Run</button>
      </form>
    </section>
  </main>

  <script>
    let currentSessionId = null;

    async function loadStatus() {
      const [healthRes, probeRes, notesRes] = await Promise.all([
        fetch('/health').then(r => r.json()),
        fetch('/api/probe').then(r => r.json()),
        fetch('/api/notes').then(r => r.json()),
      ]);

      document.getElementById('health-label').textContent =
        'Provider: ' + healthRes.provider + ' (' + healthRes.model + ')';

      const probeHtml = [
        ...probeRes.cliEngines.map(e =>
          '<div class="engine-row"><div><strong>' + e.name + '</strong><div class="engine-meta">' + (e.version || e.role) + '</div></div>' +
          '<span class="badge ' + (e.available ? 'ok' : 'off') + '">' + (e.available ? 'READY' : 'N/A') + '</span></div>'
        ),
        ...probeRes.apiProviders.map(p =>
          '<div class="engine-row"><div><strong>' + p.name + '</strong><div class="engine-meta">' + p.envVar + '</div></div>' +
          '<span class="badge ' + (p.configured ? 'ok' : 'off') + '">' + (p.configured ? 'SET' : 'UNSET') + '</span></div>'
        )
      ].join('');
      document.getElementById('probe-list').innerHTML = probeHtml;

      const notes = notesRes.notes || [];
      document.getElementById('notes-list').innerHTML = notes.length === 0
        ? 'No notes yet. Try "写入个人笔记".'
        : notes.map(n =>
            '<div class="engine-row"><div><strong>#' + n.id + ' ' + escapeHtml(n.title) + '</strong><div class="engine-meta">' + escapeHtml(n.content.slice(0, 80)) + '</div></div></div>'
          ).join('');
    }

    function escapeHtml(str) {
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    }

    function appendEvent(tag, text) {
      const box = document.getElementById('stream-output');
      const div = document.createElement('div');
      div.className = 'event-line';
      div.innerHTML = '<span class="event-tag">' + escapeHtml(tag) + '</span>' + escapeHtml(text);
      box.appendChild(div);
      box.scrollTop = box.scrollHeight;
    }

    async function runQuery(query) {
      const box = document.getElementById('stream-output');
      const btn = document.getElementById('send-btn');
      btn.disabled = true;
      box.innerHTML = '';
      appendEvent('user', query);

      let answerDiv = null;

      try {
        const res = await fetch('/api/tasks/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            query,
            sessionId: currentSessionId || undefined,
            channel: 'web'
          })
        });

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const blocks = buffer.split('\\n\\n');
          buffer = blocks.pop() || '';

          for (const block of blocks) {
            const dataLine = block.split('\\n').find(l => l.startsWith('data:'));
            if (!dataLine) continue;
            const payload = JSON.parse(dataLine.slice(5).trim());

            if (payload.type === 'session') {
              currentSessionId = payload.sessionId;
              appendEvent('session', payload.sessionId + ' | ' + payload.provider + '/' + payload.model);
            } else if (payload.type === 'step') {
              appendEvent('step', payload.step + '/' + payload.maxSteps);
            } else if (payload.type === 'thought') {
              appendEvent('thought', payload.text);
            } else if (payload.type === 'tool_call') {
              appendEvent('tool_call', payload.name + '(' + JSON.stringify(payload.arguments) + ')');
            } else if (payload.type === 'tool_result') {
              appendEvent('tool_result', payload.name + ' [' + (payload.ok ? 'ok' : 'err') + '] -> ' + payload.output.slice(0, 260));
            } else if (payload.type === 'delta') {
              if (!answerDiv) {
                answerDiv = document.createElement('div');
                answerDiv.className = 'event-line';
                answerDiv.innerHTML = '<span class="event-tag">answer</span><span class="answer-text"></span>';
                box.appendChild(answerDiv);
              }
              answerDiv.querySelector('.answer-text').textContent += payload.text;
              box.scrollTop = box.scrollHeight;
            } else if (payload.type === 'done') {
              appendEvent('done', 'status=' + payload.status + ', steps=' + payload.steps);
            } else if (payload.type === 'error') {
              appendEvent('error', payload.message);
            }
          }
        }
      } catch (err) {
        appendEvent('error', String(err));
      } finally {
        btn.disabled = false;
        loadStatus();
      }
    }

    document.getElementById('query-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = document.getElementById('query-input');
      const query = input.value.trim();
      if (!query) return;
      input.value = '';
      runQuery(query);
    });

    document.querySelectorAll('.chip').forEach(chip => {
      chip.addEventListener('click', () => runQuery(chip.dataset.q));
    });

    loadStatus();
  </script>
</body>
</html>`;
}
