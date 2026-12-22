/**
 * @file src/sdk/client.ts
 * @description 零依赖 TypeScript SDK 客户端，用于外部平台/前端应用调用 Personal Agent 后端。
 */

import type { AgentEvent } from '../core/types.js';
import type {
  MemoryNoteRecord,
  SessionRecord,
  TaskRunRecord,
  TraceSpanRecord,
} from '../db/repositories.js';
import type { EnvironmentProbeReport } from '../probe/environment.js';
import type { ToolSchema } from '../providers/types.js';

/** SDK 客户端初始化配置 */
export interface PersonalAgentClientOptions {
  /** Personal Agent 后端地址，默认 `http://127.0.0.1:3456` */
  baseUrl?: string;
  /** 可注入自定义 `fetch` 实现（例如测试替身、带鉴权拦截器的封装 fetch） */
  fetchImpl?: typeof fetch;
}

/** 发起一次 Agent 任务的请求参数 */
export interface TaskInput {
  /** 用户的自然语言指令或结构化任务描述 */
  query: string;
  /** 可选：传入已有会话 ID 可延续多轮上下文 */
  sessionId?: string;
  /** 可选：标记请求来源渠道（默认 `sdk`，对接飞书/内部平台时可传 `feishu` 等） */
  channel?: string;
  /** 可选：覆盖本次任务的最大循环步数 */
  maxSteps?: number;
}

/**
 * 零依赖 TypeScript SDK 客户端。
 *
 * 【未来怎么对接到其他平台？】
 * 不管是你们公司内部的协作平台、飞书机器人后台、浏览器插件，还是你自己写的 React/Next.js 前端，
 * 只要引入这个 `PersonalAgentClient`，3 行代码就能发起任务并实时收到每一步进度事件：
 *
 * ```ts
 * const client = new PersonalAgentClient({ baseUrl: 'http://127.0.0.1:3456' });
 * for await (const event of client.streamTask({ query: '帮我检测本机环境' })) {
 *   console.log(event);
 * }
 * ```
 */
export class PersonalAgentClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  /**
   * 创建 SDK 客户端实例。
   * @param options 后端地址与可选自定义 fetch
   */
  constructor(options: PersonalAgentClientOptions = {}) {
    // 去掉末尾多余斜杠，避免后面拼 `/api/...` 时出现双斜杠 `//api/...`
    this.baseUrl = (options.baseUrl ?? 'http://127.0.0.1:3456').replace(
      /\/+$/,
      '',
    );
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /**
   * 检查后端服务是否存活，并返回当前生效的模型提供方与数据库路径。
   * @returns 健康状态摘要对象
   */
  async health(): Promise<{
    ok: boolean;
    provider: string;
    model: string;
    databasePath: string;
    timestamp: string;
  }> {
    const res = await this.fetchImpl(`${this.baseUrl}/health`);
    if (!res.ok) throw new Error(`Health check failed: HTTP ${res.status}`);
    return (await res.json()) as {
      ok: boolean;
      provider: string;
      model: string;
      databasePath: string;
      timestamp: string;
    };
  }

  /**
   * 远程触发一次实时环境探测，获取宿主机上 Codex / AGY / Git / Playwright / API Key 的可用状态。
   * @returns 完整的环境探测与路由建议报告
   */
  async probe(): Promise<EnvironmentProbeReport> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/probe`);
    if (!res.ok) throw new Error(`Probe failed: HTTP ${res.status}`);
    return (await res.json()) as EnvironmentProbeReport;
  }

  /**
   * 拉取最近活跃的会话列表。
   * @param limit 最多返回条数，默认 20
   * @returns 按最后更新时间倒序排列的会话数组
   */
  async listSessions(limit = 20): Promise<SessionRecord[]> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/api/sessions?limit=${encodeURIComponent(limit)}`,
    );
    if (!res.ok) throw new Error(`List sessions failed: HTTP ${res.status}`);
    const data = (await res.json()) as { sessions: SessionRecord[] };
    return data.sessions;
  }

  /**
   * 拉取最近的任务执行审计日志（含步数、状态与耗时）。
   * @param limit 最多返回条数，默认 20
   * @returns 按开始时间倒序排列的执行记录数组
   */
  async listRuns(limit = 20): Promise<TaskRunRecord[]> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/api/runs?limit=${encodeURIComponent(limit)}`,
    );
    if (!res.ok) throw new Error(`List runs failed: HTTP ${res.status}`);
    const data = (await res.json()) as { runs: TaskRunRecord[] };
    return data.runs;
  }

  /**
   * 往个人 SQLite 知识库新增一条笔记（服务端会自动同步 FTS5 检索索引）。
   * @param input 笔记标题、正文与可选标签数组
   * @returns 落库后的完整笔记记录（含自增 id）
   */
  async saveNote(input: {
    title: string;
    content: string;
    tags?: string[];
  }): Promise<MemoryNoteRecord> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) throw new Error(`Save note failed: HTTP ${res.status}`);
    const data = (await res.json()) as { note: MemoryNoteRecord };
    return data.note;
  }

  /**
   * 在个人知识库中按关键词检索笔记（服务端走 FTS5 + 中文子串混合检索）。
   * @param query 搜索关键词
   * @returns 命中的笔记列表
   */
  async searchNotes(query: string): Promise<MemoryNoteRecord[]> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/api/notes?q=${encodeURIComponent(query)}`,
    );
    if (!res.ok) throw new Error(`Search notes failed: HTTP ${res.status}`);
    const data = (await res.json()) as { notes: MemoryNoteRecord[] };
    return data.notes;
  }

  /**
   * 非流式发起一次 Agent 任务：等待整个循环执行完毕后一次性返回完整结果与事件明细。
   * 适合不需要实时打字机展示的 Webhook / 定时任务 / 后端批处理场景。
   *
   * @param input 任务参数（query、可选 sessionId 等）
   * @returns 执行摘要（sessionId、status、steps、finalAnswer、完整 events）
   */
  async runTask(input: TaskInput): Promise<{
    sessionId: string;
    runId: string;
    status: 'completed' | 'max_steps' | 'error';
    steps: number;
    finalAnswer: string;
    error?: string;
    events: AgentEvent[];
  }> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/tasks/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'sdk', ...input }),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`runTask failed (HTTP ${res.status}): ${text}`);
    }
    return (await res.json()) as {
      sessionId: string;
      runId: string;
      status: 'completed' | 'max_steps' | 'error';
      steps: number;
      finalAnswer: string;
      error?: string;
      events: AgentEvent[];
    };
  }

  /**
   * 流式调用核心实现（前端最值得细看的 SSE 客户端解析写法）：
   * 为什么不用浏览器原生的 `EventSource`？
   * 因为浏览器原生 `EventSource` 只支持 GET 请求、不能带 POST Body 和自定义鉴权 Header！
   * 行业标准做法就是下面这样：用 `fetch(POST)` + `res.body.getReader()` 逐块读取字节流，
   * 用 `TextDecoder({ stream: true })` 防止中文 UTF-8 字节被截断乱码，按空行 `\n\n` 切分出每一帧 `data:` JSON。
   *
   * @param input 任务参数
   * @yields 服务端实时推送的每一个 `AgentEvent` 对象
   */
  async *streamTask(input: TaskInput): AsyncGenerator<AgentEvent, void, void> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/tasks/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'sdk', ...input }),
    });

    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '');
      throw new Error(`streamTask failed (HTTP ${res.status}): ${text}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      // `{ stream: true }` 很关键：避免一个中文字符的 3 个字节刚好被 TCP 拆在两个 chunk 里导致乱码
      buffer += decoder.decode(value, { stream: true });

      // SSE 协议规定每条消息以两个换行 `\n\n` 结束；最后一段可能还不完整，留在 buffer 等下一块数据
      const frames = buffer.split('\n\n');
      buffer = frames.pop() ?? '';

      for (const frame of frames) {
        const dataLine = frame
          .split('\n')
          .find((line) => line.startsWith('data:'));
        if (!dataLine) continue;
        const jsonStr = dataLine.slice(5).trim();
        if (!jsonStr) continue;
        yield JSON.parse(jsonStr) as AgentEvent;
      }
    }
  }

  /**
   * 查询单轮任务（Run）的节点级 Trace 详情（含每个 LLM/工具节点的毫秒耗时与完整输入输出）。
   * @param runId 单轮任务 ID（如 `run_xxx`）
   * @returns 任务摘要与按执行顺序排列的 Span 数组
   */
  async getRunTrace(runId: string): Promise<{
    run: TaskRunRecord;
    spans: TraceSpanRecord[];
  }> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/api/runs/${encodeURIComponent(runId)}/trace`,
    );
    if (!res.ok) throw new Error(`getRunTrace failed: HTTP ${res.status}`);
    return (await res.json()) as {
      run: TaskRunRecord;
      spans: TraceSpanRecord[];
    };
  }

  /**
   * 查询单个会话组（Session Group）下全部轮次的 Trace 痕迹。
   * @param sessionId 会话 ID（如 `sess_xxx`）
   * @returns 会话元信息、该会话组下所有轮次 `runs` 与全部节点 `spans`
   */
  async getSessionTrace(sessionId: string): Promise<{
    session: SessionRecord;
    runs: TaskRunRecord[];
    spans: TraceSpanRecord[];
  }> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/api/sessions/${encodeURIComponent(sessionId)}/trace`,
    );
    if (!res.ok) throw new Error(`getSessionTrace failed: HTTP ${res.status}`);
    return (await res.json()) as {
      session: SessionRecord;
      runs: TaskRunRecord[];
      spans: TraceSpanRecord[];
    };
  }

  /**
   * 获取服务端所有已注册工具的 JSON Schema 清单。
   * @returns 工具定义数组
   */
  async listTools(): Promise<ToolSchema[]> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/tools`);
    if (!res.ok) throw new Error(`listTools failed: HTTP ${res.status}`);
    const data = (await res.json()) as { tools: ToolSchema[] };
    return data.tools;
  }

  /**
   * 绕过大模型独立执行单个工具（Tool Playground），不消耗模型 Token。
   * @param name 工具名称
   * @param args 传给工具的参数对象
   * @returns 工具执行状态、毫秒耗时与输出结果
   */
  async executeTool(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<{
    name: string;
    ok: boolean;
    durationMs: number;
    output: string;
  }> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/api/tools/${encodeURIComponent(name)}/execute`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ arguments: args }),
      },
    );
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`executeTool failed (HTTP ${res.status}): ${text}`);
    }
    return (await res.json()) as {
      name: string;
      ok: boolean;
      durationMs: number;
      output: string;
    };
  }
}

