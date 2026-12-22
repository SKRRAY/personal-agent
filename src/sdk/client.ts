import type { AgentEvent } from '../core/types.js';
import type { MemoryNoteRecord, SessionRecord, TaskRunRecord } from '../db/repositories.js';
import type { EnvironmentProbeReport } from '../probe/environment.js';

export interface PersonalAgentClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface TaskInput {
  query: string;
  sessionId?: string;
  channel?: string;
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

  constructor(options: PersonalAgentClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? 'http://127.0.0.1:3456').replace(
      /\/+$/,
      '',
    );
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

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

  async probe(): Promise<EnvironmentProbeReport> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/probe`);
    if (!res.ok) throw new Error(`Probe failed: HTTP ${res.status}`);
    return (await res.json()) as EnvironmentProbeReport;
  }

  async listSessions(limit = 20): Promise<SessionRecord[]> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/api/sessions?limit=${encodeURIComponent(limit)}`,
    );
    if (!res.ok) throw new Error(`List sessions failed: HTTP ${res.status}`);
    const data = (await res.json()) as { sessions: SessionRecord[] };
    return data.sessions;
  }

  async listRuns(limit = 20): Promise<TaskRunRecord[]> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/api/runs?limit=${encodeURIComponent(limit)}`,
    );
    if (!res.ok) throw new Error(`List runs failed: HTTP ${res.status}`);
    const data = (await res.json()) as { runs: TaskRunRecord[] };
    return data.runs;
  }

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

  async searchNotes(query: string): Promise<MemoryNoteRecord[]> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/api/notes?q=${encodeURIComponent(query)}`,
    );
    if (!res.ok) throw new Error(`Search notes failed: HTTP ${res.status}`);
    const data = (await res.json()) as { notes: MemoryNoteRecord[] };
    return data.notes;
  }

  /** 非流式调用：等整个任务结束后一次性拿回结果对象 */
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
}
