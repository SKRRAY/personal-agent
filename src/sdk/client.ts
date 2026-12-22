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
 * Zero-dependency TypeScript SDK for integrating Personal Agent into:
 * - Frontend web apps / browser extensions
 * - Internal company collaboration platforms (Feishu / Slack / ticket portals)
 * - Other Node.js automation scripts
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
   * Streams AgentEvents over SSE as an AsyncGenerator.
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
      buffer += decoder.decode(value, { stream: true });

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
