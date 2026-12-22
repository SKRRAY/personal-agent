/**
 * @file src/web/app.js
 * @description Personal Agent Workbench 前端核心交互逻辑（原生 ES Module，零额外构建依赖）。
 *
 * 【模块划分】
 * 1. 全局状态（`state`）：集中管理当前会话、单轮/整组 Trace、选中 Span、原始 SSE 帧、工具与笔记列表；
 * 2. 顶部导航与数据加载：拉取 `/health`、`/api/probe`、`/api/sessions`、`/api/tools`、`/api/notes`；
 * 3. 多轮对话与实时 SSE 推流：通过 `fetch(POST /api/tasks/stream)` 消费流式事件，实时刷新回复与右侧瀑布图；
 * 4. Trace 瀑布图与节点透视镜：支持「单轮 Trace」与「会话组全轮」切换，点击任意 LLM/工具节点看完整输入输出；
 * 5. 单工具独立调试与个人知识库管理。
 */

const state = {
  /** 当前激活的主视图 ID：view-chat | view-tools | view-notes */
  activeView: 'view-chat',
  /** 历史会话列表 */
  sessions: [],
  /** 当前选中的会话 ID（null 表示尚未发消息的新对话） */
  activeSessionId: null,
  /** 当前会话的消息列表 */
  messages: [],
  /** 当前会话组下的全部单轮 Run 记录 */
  sessionRuns: [],
  /** 当前会话组下的全部执行节点 Span 记录 */
  sessionSpans: [],
  /** 当前聚焦展示的单轮 Run ID（用于“单轮 Trace”模式） */
  focusedRunId: null,
  /** Trace 展示模式：'run'（单轮） | 'session'（整个会话组全部轮次） */
  traceMode: 'run',
  /** 当前在瀑布图中被点击选中的 Span ID */
  selectedSpanId: null,
  /** 节点透视镜当前 Tab：input | output | meta | sse */
  inspectorTab: 'input',
  /** 最近一次流式请求收到的原始 SSE 帧（方便前端核对底层协议） */
  rawSseFrames: [],
  /** 正在运行流式请求时锁住发送按钮 */
  isStreaming: false,
  /** 本机实时环境探测报告 */
  probeReport: null,
  /** 所有已注册工具的 Schema 列表 */
  tools: [],
  /** 单工具调试区当前选中的工具名 */
  selectedToolName: null,
};

/** 首次进入空白对话时的 4 个一键体验指令 */
const STARTER_PROMPTS = [
  '帮我检测当前环境有哪些 CLI 引擎',
  '记住：我们的前端项目统一使用 pnpm 和 TypeScript',
  '搜索笔记 TypeScript',
  '看看当前代码仓的目录文件',
];

/**
 * 转义 HTML 特殊字符，防止模型输出或笔记内容里的 `<script>` 触发 XSS。
 * @param {unknown} raw 任意文本
 * @returns {string} 安全转义后的 HTML 字符串
 */
function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * 尝试把 JSON 字符串格式化为缩进易读版本；如果不是合法 JSON 则原样返回。
 * @param {string} text 原始字符串
 * @returns {string} 格式化后的文本
 */
function prettyJson(text) {
  if (!text) return '(空)';
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return String(text);
  }
}

/**
 * 格式化 ISO 时间戳为简洁的本地时分秒（如 `16:45:12`）。
 * @param {string} iso ISO 时间字符串
 * @returns {string} 简洁时间文本
 */
function formatShortTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('zh-CN', { hour12: false });
}

/**
 * 根据工具 JSON Schema 生成一份开箱即用的默认入参模板。
 * @param {object} tool 工具 Schema 对象
 * @returns {Record<string, unknown>} 默认参数对象
 */
function buildToolArgsTemplate(tool) {
  const props = tool.parameters?.properties || {};
  const template = {};
  for (const [key, spec] of Object.entries(props)) {
    if (key === 'dryRun') {
      template[key] = true;
    } else if (key === 'engine') {
      template[key] = 'codex';
    } else if (key === 'args') {
      template[key] = ['--version'];
    } else if (key === 'dir') {
      template[key] = '.';
    } else if (key === 'filePath') {
      template[key] = 'package.json';
    } else if (spec.type === 'array') {
      template[key] = [];
    } else if (spec.type === 'number') {
      template[key] = 5;
    } else if (spec.type === 'boolean') {
      template[key] = false;
    } else {
      template[key] = '';
    }
  }
  return template;
}

/* ============================================================================
   一、基础数据拉取与顶部状态刷新
   ============================================================================ */

/** 拉取服务健康状态，刷新右上角模型指示器 */
async function loadHealth() {
  const chipLabel = document.getElementById('provider-label');
  const dot = document.getElementById('provider-dot');
  try {
    const data = await fetch('/health').then((r) => r.json());
    chipLabel.textContent = `${data.provider} / ${data.model}`;
    dot.className = `status-dot ${data.provider === 'mock' ? 'mock' : ''}`;
  } catch {
    chipLabel.textContent = '后端离线';
    dot.className = 'status-dot mock';
  }
}

/** 拉取本机实时环境探测报告，同步刷新左栏底部绿灯条和“单工具调试”页探测表 */
async function loadProbe() {
  try {
    const report = await fetch('/api/probe').then((r) => r.json());
    state.probeReport = report;
    renderMiniEngines();
    renderProbeDetail();
  } catch (err) {
    document.getElementById('engine-mini-grid').textContent = `探测失败: ${err}`;
  }
}

/** 拉取历史会话列表；如果还没有选中会话且存在历史会话，自动打开最近一条 */
async function loadSessions(autoSelectLatest = false) {
  const data = await fetch('/api/sessions?limit=30').then((r) => r.json());
  state.sessions = data.sessions || [];
  renderSessionList();

  if (autoSelectLatest && !state.activeSessionId && state.sessions.length > 0) {
    await selectSession(state.sessions[0].id);
  }
}

/**
 * 选中某个会话组：并发拉取它的全部消息记录 + 该会话组下所有轮次的 Trace（runs + spans）。
 * @param {string} sessionId 目标会话 ID
 */
async function selectSession(sessionId) {
  state.activeSessionId = sessionId;
  renderSessionList();

  const [msgData, traceData] = await Promise.all([
    fetch(`/api/sessions/${encodeURIComponent(sessionId)}/messages`).then((r) => r.json()),
    fetch(`/api/sessions/${encodeURIComponent(sessionId)}/trace`).then((r) => r.json()),
  ]);

  state.messages = msgData.messages || [];
  state.sessionRuns = traceData.runs || [];
  state.sessionSpans = traceData.spans || [];

  // 默认把右侧瀑布图聚焦到该会话组最近的一轮执行
  const latestRun = state.sessionRuns[state.sessionRuns.length - 1];
  state.focusedRunId = latestRun ? latestRun.id : null;
  const focusedSpans = state.sessionSpans.filter((s) => s.runId === state.focusedRunId);
  state.selectedSpanId = focusedSpans[0]?.id ?? state.sessionSpans[0]?.id ?? null;

  document.getElementById('active-session-title').textContent =
    msgData.session?.title || '会话详情';
  document.getElementById('active-session-id').textContent = sessionId;

  renderChatMessages();
  renderWaterfall();
  renderInspector();
}

/** 重置到全新的空白对话 */
function startNewSession() {
  state.activeSessionId = null;
  state.messages = [];
  state.sessionRuns = [];
  state.sessionSpans = [];
  state.focusedRunId = null;
  state.selectedSpanId = null;
  state.rawSseFrames = [];

  document.getElementById('active-session-title').textContent = '新对话';
  document.getElementById('active-session-id').textContent = '';

  renderSessionList();
  renderChatMessages();
  renderWaterfall();
  renderInspector();
  document.getElementById('chat-input').focus();
}

/* ============================================================================
   二、视图 1 渲染：会话列表、对话消息、瀑布图、节点透视镜
   ============================================================================ */

/** 渲染左栏会话组列表 */
function renderSessionList() {
  const el = document.getElementById('session-list');
  if (state.sessions.length === 0) {
    el.innerHTML =
      '<div style="padding:14px 8px;color:var(--ink-muted);font-size:12.5px;">暂无历史会话，在中间发送第一句话即会自动创建。</div>';
    return;
  }

  el.innerHTML = state.sessions
    .map(
      (s) => `
      <button type="button" class="session-item ${s.id === state.activeSessionId ? 'active' : ''}" data-sid="${escapeHtml(s.id)}">
        <div class="session-item-title">${escapeHtml(s.title)}</div>
        <div class="session-item-meta">
          <span>${escapeHtml(s.channel)}</span>
          <span>${formatShortTime(s.updatedAt)}</span>
        </div>
      </button>`,
    )
    .join('');

  el.querySelectorAll('.session-item').forEach((btn) => {
    btn.addEventListener('click', () => selectSession(btn.dataset.sid));
  });
}

/** 渲染左栏底部紧凑引擎状态胶囊 */
function renderMiniEngines() {
  const el = document.getElementById('engine-mini-grid');
  if (!state.probeReport) return;

  const items = [
    ...state.probeReport.cliEngines.map((e) => ({
      label: e.binary,
      ready: e.available,
      title: e.available ? `${e.name}: ${e.version || e.path}` : `${e.name}: 未检测到`,
    })),
    ...state.probeReport.apiProviders
      .filter((p) => p.envVar === 'GEMINI_API_KEY')
      .map((p) => ({
        label: 'gemini-api',
        ready: p.configured,
        title: p.configured ? 'GEMINI_API_KEY 已配置' : '未配置 GEMINI_API_KEY（当前走 Mock）',
      })),
  ];

  el.innerHTML = items
    .map(
      (item) =>
        `<span class="engine-tag ${item.ready ? 'ready' : ''}" title="${escapeHtml(item.title)}">${escapeHtml(item.label)}</span>`,
    )
    .join('');
}

/**
 * 渲染中栏多轮对话流：
 * 把数据库里的平铺 `messages` 与 `sessionRuns` 结合，给每一轮回答挂载：
 *   - 涉及的工具调用摘要条（点一下直接定位到右侧对应 Tool Span）；
 *   - 底部「查看本轮 Trace」按钮（一键切换右侧瀑布图到该轮）。
 */
function renderChatMessages(streamingDraft = null) {
  const el = document.getElementById('chat-messages');

  if (state.messages.length === 0 && !streamingDraft) {
    el.innerHTML = `
      <div class="empty-guide">
        <h2>开始一次带全程追踪的对话</h2>
        <p>发出问题后，右侧会实时画出 Agent Loop 中每一个模型决策节点与工具调用的毫秒耗时、完整输入和返回结果。点下面任意一句立刻体验：</p>
        <div class="starter-list">
          ${STARTER_PROMPTS.map(
            (q) =>
              `<button type="button" class="starter-btn" data-starter="${escapeHtml(q)}">${escapeHtml(q)}</button>`,
          ).join('')}
        </div>
      </div>`;

    el.querySelectorAll('.starter-btn').forEach((btn) => {
      btn.addEventListener('click', () => sendQuery(btn.dataset.starter));
    });
    return;
  }

  // 把存储的消息按轮次渲染（只把 user 与最终 assistant 渲染为主对话块，工具调用以内嵌标签展示）
  const blocks = [];
  let runCursor = 0;

  for (let i = 0; i < state.messages.length; i += 1) {
    const msg = state.messages[i];
    if (msg.role === 'user') {
      blocks.push(`
        <article class="msg-block user">
          <div class="msg-role"><span>你</span><span>${formatShortTime(msg.createdAt)}</span></div>
          <div class="msg-content">${escapeHtml(msg.content)}</div>
        </article>`);
      continue;
    }

    // 跳过中间“仅发起工具调用”的 assistant 与 tool 消息，把它们归并到对应轮次的最终回复下展示
    if (msg.role === 'tool' || (msg.role === 'assistant' && msg.toolCallsJson)) {
      continue;
    }

    if (msg.role === 'assistant') {
      const matchedRun = state.sessionRuns[runCursor] || null;
      runCursor += 1;
      const runSpans = matchedRun
        ? state.sessionSpans.filter((s) => s.runId === matchedRun.id)
        : [];
      const toolSpans = runSpans.filter((s) => s.kind === 'tool');

      const toolChipsHtml =
        toolSpans.length > 0
          ? `<div class="inline-steps">${toolSpans
              .map(
                (sp) => `
              <button type="button" class="inline-step-chip" data-focus-run="${escapeHtml(sp.runId)}" data-focus-span="${escapeHtml(sp.id)}">
                <span>Step ${sp.step} tool: ${escapeHtml(sp.name)}</span>
                <span class="pill ${sp.status === 'ok' ? 'ok' : 'err'}">${sp.status.toUpperCase()} ${sp.durationMs}ms</span>
              </button>`,
              )
              .join('')}</div>`
          : '';

      const footerHtml = matchedRun
        ? `<div class="turn-footer">
             <span>${matchedRun.steps} 步 / ${runSpans.length} 节点 / ${matchedRun.durationMs ?? 0} ms</span>
             <button type="button" class="btn btn-ghost" data-focus-run="${escapeHtml(matchedRun.id)}">查看本轮 Trace</button>
           </div>`
        : '';

      blocks.push(`
        <article class="msg-block assistant">
          <div class="msg-role">
            <span>Personal Agent ${msg.model ? `(${escapeHtml(msg.model)})` : ''}</span>
            <span>${formatShortTime(msg.createdAt)}</span>
          </div>
          ${toolChipsHtml}
          <div class="msg-content">${escapeHtml(msg.content)}</div>
          ${footerHtml}
        </article>`);
    }
  }

  // 如果当前正在接收实时 SSE 推流，在底部追加实时动态块
  if (streamingDraft) {
    const liveChips = streamingDraft.spans
      .map(
        (sp) => `
        <button type="button" class="inline-step-chip" data-focus-run="${escapeHtml(sp.runId)}" data-focus-span="${escapeHtml(sp.id)}">
          <span>Step ${sp.step} ${sp.kind}: ${escapeHtml(sp.name)}</span>
          <span class="pill ${sp.status === 'ok' ? 'ok' : 'err'}">${sp.status.toUpperCase()} ${sp.durationMs}ms</span>
        </button>`,
      )
      .join('');

    blocks.push(`
      <article class="msg-block assistant">
        <div class="msg-role">
          <span>Personal Agent（执行中...）</span>
          <span>${escapeHtml(streamingDraft.statusLine)}</span>
        </div>
        ${liveChips ? `<div class="inline-steps">${liveChips}</div>` : ''}
        <div class="msg-content">${escapeHtml(streamingDraft.answerText || '等待模型响应...')}</div>
      </article>`);
  }

  el.innerHTML = blocks.join('');

  // 绑定每轮底部的「查看本轮 Trace」和内嵌工具芯片点击事件
  el.querySelectorAll('[data-focus-run]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.focusedRunId = btn.dataset.focusRun;
      state.traceMode = 'run';
      updateTraceModeButtons();
      if (btn.dataset.focusSpan) {
        state.selectedSpanId = btn.dataset.focusSpan;
      } else {
        const first = state.sessionSpans.find((s) => s.runId === state.focusedRunId);
        state.selectedSpanId = first ? first.id : null;
      }
      renderWaterfall();
      renderInspector();
    });
  });

  el.scrollTop = el.scrollHeight;
}

/**
 * 渲染右侧 Trace 瀑布图（核心可视化组件）：
 * - `run` 模式：只展示当前聚焦单轮（`focusedRunId`）内所有 LLM / Tool 节点的精确耗时条；
 * - `session` 模式：按轮次分组展示整个会话组内第 1 轮、第 2 轮... 全部历史执行痕迹。
 */
function renderWaterfall() {
  const el = document.getElementById('waterfall-area');

  const runsToShow =
    state.traceMode === 'session'
      ? state.sessionRuns
      : state.sessionRuns.filter((r) => r.id === state.focusedRunId);

  if (runsToShow.length === 0) {
    el.innerHTML =
      '<div style="padding:18px;color:var(--ink-muted);font-size:13px;">发送一条消息后，这里会实时展示每个 LLM 推理节点与工具调用的毫秒耗时瀑布图。</div>';
    return;
  }

  const html = runsToShow
    .map((run, idx) => {
      const spans = state.sessionSpans.filter((s) => s.runId === run.id);
      const totalMs = Math.max(
        run.durationMs ?? 0,
        spans.reduce((acc, s) => acc + s.durationMs, 0),
        1,
      );
      const turnNumber =
        state.sessionRuns.findIndex((r) => r.id === run.id) + 1 || idx + 1;

      const rowsHtml =
        spans.length === 0
          ? '<div style="padding:10px;color:var(--ink-muted);font-size:12px;">等待节点 Span 记录...</div>'
          : spans
              .map((sp) => {
                // 按耗时占比计算进度条宽度（最小 4% 保证 0ms/1ms 的本地工具也清晰可点）
                const widthPct = Math.max(4, Math.min(100, Math.round((sp.durationMs / totalMs) * 100)));
                const isErr = sp.status === 'error';
                const kindClass = isErr ? 'error' : sp.kind;
                return `
                  <button type="button" class="span-row ${sp.id === state.selectedSpanId ? 'selected' : ''}" data-span-id="${escapeHtml(sp.id)}">
                    <span class="step-badge">S${sp.step}</span>
                    <span class="kind-badge ${kindClass}">${isErr ? 'ERR' : sp.kind.toUpperCase()}</span>
                    <span class="span-name" title="${escapeHtml(sp.name)}">${escapeHtml(sp.name)}</span>
                    <span class="bar-track"><span class="bar-fill ${kindClass}" style="width:${widthPct}%"></span></span>
                    <span class="span-ms">${sp.durationMs} ms</span>
                  </button>`;
              })
              .join('');

      return `
        <div class="run-group">
          <div class="run-group-head">
            <span class="run-group-query" title="${escapeHtml(run.query)}">第 ${turnNumber} 轮：${escapeHtml(run.query)}</span>
            <span class="run-group-stats">${escapeHtml(run.status)} | ${run.durationMs ?? 0} ms</span>
          </div>
          ${rowsHtml}
        </div>`;
    })
    .join('');

  el.innerHTML = html;

  el.querySelectorAll('.span-row').forEach((row) => {
    row.addEventListener('click', () => {
      state.selectedSpanId = row.dataset.spanId;
      renderWaterfall();
      renderInspector();
    });
  });
}

/**
 * 渲染右栏下半区「节点详情透视镜」：
 * - `input`：发给该 LLM/工具节点的完整原始输入 JSON；
 * - `output`：节点返回的完整原始输出 JSON（模型决策 / 工具返回值）；
 * - `meta`：节点耗时、状态、时间戳、Token 消耗与错误信息；
 * - `sse`：最近一次流式请求的全部原始 SSE 报文帧。
 */
function renderInspector() {
  const el = document.getElementById('inspector-body');

  if (state.inspectorTab === 'sse') {
    if (state.rawSseFrames.length === 0) {
      el.textContent = '发送一次流式任务后，这里会按顺序记录收到的每一帧原始 SSE 数据。';
      return;
    }
    el.textContent = state.rawSseFrames.join('\n\n');
    return;
  }

  const span = state.sessionSpans.find((s) => s.id === state.selectedSpanId);
  if (!span) {
    el.textContent = '点击上方任意 LLM 或工具节点，查看该步骤的完整输入、决策与返回值。';
    return;
  }

  if (state.inspectorTab === 'input') {
    el.textContent = prettyJson(span.inputJson);
    return;
  }

  if (state.inspectorTab === 'output') {
    el.textContent = prettyJson(span.outputJson);
    return;
  }

  // `meta` 标签页：结构化展示关键性能与 Token 指标
  el.innerHTML = `
    <div class="kv-grid">
      <div class="kv-key">Span ID</div><div>${escapeHtml(span.id)}</div>
      <div class="kv-key">所属 Run</div><div>${escapeHtml(span.runId)}</div>
      <div class="kv-key">类型 / 步数</div><div>${escapeHtml(span.kind.toUpperCase())} / Step ${span.step}</div>
      <div class="kv-key">节点名称</div><div>${escapeHtml(span.name)}</div>
      <div class="kv-key">状态</div><div><span class="pill ${span.status === 'ok' ? 'ok' : 'err'}">${escapeHtml(span.status.toUpperCase())}</span></div>
      <div class="kv-key">节点耗时</div><div>${span.durationMs} ms</div>
      <div class="kv-key">开始时间</div><div>${escapeHtml(span.startedAt)}</div>
      <div class="kv-key">结束时间</div><div>${escapeHtml(span.endedAt)}</div>
      <div class="kv-key">Prompt Tokens</div><div>${span.promptTokens ?? '-'}</div>
      <div class="kv-key">Output Tokens</div><div>${span.completionTokens ?? '-'}</div>
      ${span.errorMessage ? `<div class="kv-key">错误信息</div><div style="color:var(--err);">${escapeHtml(span.errorMessage)}</div>` : ''}
    </div>`;
}

/** 同步“单轮 Trace / 会话组全轮”切换按钮的高亮状态 */
function updateTraceModeButtons() {
  document.querySelectorAll('[data-trace-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.traceMode === state.traceMode);
  });
}

/* ============================================================================
   三、发送消息并消费实时 SSE 事件流
   ============================================================================ */

/**
 * 向 `POST /api/tasks/stream` 发起一次流式任务请求，
 * 边接收 SSE 帧边实时刷新中栏回复与右侧 Trace 瀑布图，完成后同步落库数据。
 *
 * @param {string} query 用户输入的指令
 */
async function sendQuery(query) {
  const trimmed = query.trim();
  if (!trimmed || state.isStreaming) return;

  state.isStreaming = true;
  state.rawSseFrames = [];
  document.getElementById('btn-send').disabled = true;

  // 先在界面上乐观追加用户消息，减少交互等待感
  state.messages.push({
    id: `local_${Date.now()}`,
    role: 'user',
    content: trimmed,
    createdAt: new Date().toISOString(),
  });

  const draft = {
    statusLine: '正在连接后端 SSE...',
    spans: [],
    answerText: '',
  };
  renderChatMessages(draft);

  try {
    const res = await fetch('/api/tasks/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: trimmed,
        sessionId: state.activeSessionId || undefined,
        channel: 'web',
      }),
    });

    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split('\n\n');
      buffer = frames.pop() || '';

      for (const frame of frames) {
        if (!frame.trim()) continue;
        state.rawSseFrames.push(frame.trim());

        const dataLine = frame
          .split('\n')
          .find((l) => l.startsWith('data:'));
        if (!dataLine) continue;

        const event = JSON.parse(dataLine.slice(5).trim());

        if (event.type === 'session') {
          state.activeSessionId = event.sessionId;
          state.focusedRunId = event.runId;
          state.sessionRuns.push({
            id: event.runId,
            sessionId: event.sessionId,
            query: trimmed,
            provider: event.provider,
            model: event.model,
            status: 'running',
            steps: 0,
            durationMs: 0,
          });
          draft.statusLine = `使用 ${event.provider}/${event.model}`;
          renderWaterfall();
        } else if (event.type === 'step') {
          draft.statusLine = `Step ${event.step}/${event.maxSteps} 推理中...`;
          renderChatMessages(draft);
        } else if (event.type === 'tool_call') {
          draft.statusLine = `正在执行工具 ${event.name}...`;
          renderChatMessages(draft);
        } else if (event.type === 'span') {
          // 收到后端实时推出来的节点 Span -> 立刻追加到瀑布图并选中最新节点
          draft.spans.push(event.span);
          state.sessionSpans.push(event.span);
          state.selectedSpanId = event.span.id;
          renderChatMessages(draft);
          renderWaterfall();
          renderInspector();
        } else if (event.type === 'delta') {
          draft.answerText += event.text;
          renderChatMessages(draft);
        } else if (event.type === 'done') {
          draft.statusLine = `完成 (${event.steps} 步)`;
        } else if (event.type === 'error') {
          draft.answerText = `执行出错：${event.message}`;
          draft.statusLine = '失败';
          renderChatMessages(draft);
        }

        if (state.inspectorTab === 'sse') {
          renderInspector();
        }
      }
    }

    // 流结束后从 SQLite 重新拉取权威会话列表、消息与精确总耗时
    await loadSessions(false);
    if (state.activeSessionId) {
      await selectSession(state.activeSessionId);
    }
    await loadNotes();
  } catch (err) {
    draft.answerText = `请求失败：${err instanceof Error ? err.message : String(err)}`;
    draft.statusLine = '网络错误';
    renderChatMessages(draft);
  } finally {
    state.isStreaming = false;
    document.getElementById('btn-send').disabled = false;
  }
}

/* ============================================================================
   四、视图 2：单工具独立调试（Tool Playground）+ 环境探针详情表
   ============================================================================ */

/** 加载服务端注册的全部工具清单 */
async function loadTools() {
  const data = await fetch('/api/tools').then((r) => r.json());
  state.tools = data.tools || [];
  document.getElementById('tools-count').textContent = `${state.tools.length} 个`;
  if (!state.selectedToolName && state.tools.length > 0) {
    state.selectedToolName = state.tools[0].name;
  }
  renderToolsList();
  renderToolDetail();
}

/** 渲染左侧工具清单 */
function renderToolsList() {
  const el = document.getElementById('tools-list');
  el.innerHTML = state.tools
    .map(
      (t) => `
      <button type="button" class="tool-card-item ${t.name === state.selectedToolName ? 'active' : ''}" data-tool="${escapeHtml(t.name)}">
        <div style="font-family:var(--mono);font-weight:600;font-size:13px;">${escapeHtml(t.name)}</div>
        <div style="font-size:12px;color:var(--ink-muted);margin-top:3px;">${escapeHtml(t.description)}</div>
      </button>`,
    )
    .join('');

  el.querySelectorAll('.tool-card-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedToolName = btn.dataset.tool;
      renderToolsList();
      renderToolDetail();
    });
  });
}

/** 渲染右侧单工具调试表单并绑定直接执行逻辑 */
function renderToolDetail() {
  const el = document.getElementById('tool-detail-panel');
  const tool = state.tools.find((t) => t.name === state.selectedToolName);
  if (!tool) {
    el.textContent = '未检测到可用工具。';
    return;
  }

  const defaultArgs = JSON.stringify(buildToolArgsTemplate(tool), null, 2);

  el.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
      <h3 style="margin:0;font-family:var(--mono);font-size:16px;">${escapeHtml(tool.name)}</h3>
      <button id="btn-run-tool" class="btn btn-primary" type="button">执行工具</button>
    </div>
    <p style="margin:6px 0 0;color:var(--ink-muted);font-size:13.5px;">${escapeHtml(tool.description)}</p>

    <label class="field-label" for="tool-args-input">输入参数 JSON（将经过服务端 Zod 强校验）</label>
    <textarea id="tool-args-input" class="code-editor">${escapeHtml(defaultArgs)}</textarea>

    <div id="tool-exec-meta" style="margin-top:10px;font-family:var(--mono);font-size:12px;color:var(--ink-muted);"></div>
    <pre id="tool-exec-output" class="code-output">点击“执行工具”即可绕过大模型直接查看工具耗时与原始返回。</pre>`;

  document.getElementById('btn-run-tool').addEventListener('click', async () => {
    const metaEl = document.getElementById('tool-exec-meta');
    const outEl = document.getElementById('tool-exec-output');
    let parsedArgs;
    try {
      parsedArgs = JSON.parse(document.getElementById('tool-args-input').value || '{}');
    } catch (e) {
      metaEl.textContent = 'JSON 格式错误';
      outEl.textContent = String(e);
      return;
    }

    metaEl.textContent = '正在执行...';
    const res = await fetch(`/api/tools/${encodeURIComponent(tool.name)}/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ arguments: parsedArgs }),
    });
    const data = await res.json();
    metaEl.innerHTML = `状态：<span class="pill ${data.ok ? 'ok' : 'err'}">${data.ok ? 'OK' : 'ERROR'}</span> &nbsp; 耗时：${data.durationMs ?? '-'} ms`;
    outEl.textContent = prettyJson(data.output ?? JSON.stringify(data));
    if (tool.name === 'save_note') {
      loadNotes();
    }
  });
}

/** 渲染本机环境探针完整表格 */
function renderProbeDetail() {
  const el = document.getElementById('probe-detail-panel');
  const r = state.probeReport;
  if (!r) return;

  const cliRows = r.cliEngines
    .map(
      (e) => `
      <tr>
        <td style="font-family:var(--mono);font-weight:600;">${escapeHtml(e.name)}</td>
        <td><span class="pill ${e.available ? 'ok' : 'off'}">${e.available ? 'READY' : 'MISSING'}</span></td>
        <td style="font-family:var(--mono);font-size:12px;">${escapeHtml(e.version || '-')}</td>
        <td style="color:var(--ink-muted);font-size:12.5px;">${escapeHtml(e.path || e.role)}</td>
      </tr>`,
    )
    .join('');

  const apiRows = r.apiProviders
    .map(
      (p) => `
      <tr>
        <td style="font-family:var(--mono);font-weight:600;">${escapeHtml(p.name)}</td>
        <td><span class="pill ${p.configured ? 'ok' : 'off'}">${p.configured ? 'SET' : 'UNSET'}</span></td>
        <td style="font-family:var(--mono);font-size:12px;">${escapeHtml(p.envVar)}</td>
        <td style="color:var(--ink-muted);font-size:12.5px;">${escapeHtml(p.role)}</td>
      </tr>`,
    )
    .join('');

  el.innerHTML = `
    <div style="font-family:var(--mono);font-size:12px;color:var(--ink-muted);margin-bottom:8px;">
      平台：${escapeHtml(r.platform)} | Node：${escapeHtml(r.nodeVersion)} | 检测时间：${formatShortTime(r.checkedAt)}
    </div>
    <table class="probe-table">
      <thead><tr><th>引擎 / Provider</th><th>状态</th><th>版本 / 环境变量</th><th>路径 / 说明</th></tr></thead>
      <tbody>${cliRows}${apiRows}</tbody>
    </table>
    <div style="margin-top:12px;font-family:var(--mono);font-size:12px;background:var(--canvas);border:1px solid var(--line);border-radius:5px;padding:10px;">
      <div><strong>推荐路由</strong></div>
      <div>chat: ${escapeHtml(r.recommendations.chat)}</div>
      <div>planning: ${escapeHtml(r.recommendations.planning)}</div>
      <div>coding: ${escapeHtml(r.recommendations.coding)}</div>
      <div>e2eVerification: ${escapeHtml(r.recommendations.e2eVerification)}</div>
    </div>`;
}

/* ============================================================================
   五、视图 3：个人 SQLite 知识库管理
   ============================================================================ */

/**
 * 加载或按关键词搜索 SQLite 知识库笔记。
 * @param {string} query 可选关键词
 */
async function loadNotes(query = '') {
  const url = query.trim()
    ? `/api/notes?q=${encodeURIComponent(query.trim())}`
    : '/api/notes';
  const data = await fetch(url).then((r) => r.json());
  const notes = data.notes || [];
  const el = document.getElementById('notes-list-panel');

  if (notes.length === 0) {
    el.innerHTML =
      '<div style="padding:20px;color:var(--ink-muted);font-size:13.5px;">暂无匹配的笔记。你可以在左侧新增一条规范或项目背景，然后回到对话里测试 Agent 召回。</div>';
    return;
  }

  el.innerHTML = notes
    .map(
      (n) => `
      <article class="note-row">
        <h3>#${n.id} ${escapeHtml(n.title)}</h3>
        <p>${escapeHtml(n.content)}</p>
        <div class="note-meta">tags: ${escapeHtml(n.tags || '无')} | source: ${escapeHtml(n.source)} | ${formatShortTime(n.updatedAt)}</div>
      </article>`,
    )
    .join('');
}

/* ============================================================================
   六、事件绑定与页面启动
   ============================================================================ */

function bindEvents() {
  // 顶部主视图 Tab 切换
  document.querySelectorAll('.nav-tab[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeView = btn.dataset.view;
      document.querySelectorAll('.nav-tab[data-view]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      document.querySelectorAll('.view-panel').forEach((panel) => {
        panel.classList.toggle('active', panel.id === state.activeView);
      });
    });
  });

  // 新建对话 & 刷新探针
  document.getElementById('btn-new-session').addEventListener('click', startNewSession);
  document.getElementById('btn-refresh-probe').addEventListener('click', loadProbe);

  // 对话表单提交 & Enter 快捷发送
  const chatInput = document.getElementById('chat-input');
  document.getElementById('chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = chatInput.value;
    chatInput.value = '';
    sendQuery(text);
  });
  chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      document.getElementById('chat-form').requestSubmit();
    }
  });

  // Trace 模式切换：单轮 Trace vs 会话组全轮
  document.querySelectorAll('[data-trace-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.traceMode = btn.dataset.traceMode;
      updateTraceModeButtons();
      renderWaterfall();
    });
  });

  // 透视镜 Tab 切换：Input / Output / Meta / SSE
  document.querySelectorAll('.inspector-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.inspectorTab = btn.dataset.inspector;
      document.querySelectorAll('.inspector-tab').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      renderInspector();
    });
  });

  // 知识库新增笔记表单
  document.getElementById('note-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = document.getElementById('note-title').value.trim();
    const content = document.getElementById('note-content').value.trim();
    const tags = document
      .getElementById('note-tags')
      .value.split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    const statusEl = document.getElementById('note-save-status');

    const res = await fetch('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, content, tags, source: 'web' }),
    });
    if (res.ok) {
      document.getElementById('note-title').value = '';
      document.getElementById('note-content').value = '';
      document.getElementById('note-tags').value = '';
      statusEl.textContent = '已保存到 SQLite 知识库';
      await loadNotes(document.getElementById('note-search').value);
      setTimeout(() => {
        statusEl.textContent = '';
      }, 2500);
    } else {
      statusEl.textContent = '保存失败，请检查标题和正文。';
    }
  });

  // 知识库实时搜索（带 180ms 防抖）
  let searchTimer = null;
  document.getElementById('note-search').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadNotes(e.target.value), 180);
  });
}

async function bootstrap() {
  bindEvents();
  renderChatMessages();
  renderWaterfall();
  renderInspector();
  await Promise.all([loadHealth(), loadProbe(), loadSessions(true), loadTools(), loadNotes()]);
}

bootstrap();
