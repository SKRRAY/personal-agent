import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeminiProvider } from '../src/providers/gemini.js';

describe('GeminiProvider', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('sends API key in header, formats tool declarations & tool responses, and parses functionCall', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                { text: 'Checking environment first.' },
                {
                  functionCall: {
                    name: 'probe_environment',
                    args: {},
                  },
                },
              ],
            },
          },
        ],
        usageMetadata: {
          promptTokenCount: 120,
          candidatesTokenCount: 25,
        },
      }),
    });

    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const provider = new GeminiProvider('test-secret-key', 'gemini-2.5-flash');
    const result = await provider.complete({
      systemPrompt: 'You are a helpful orchestrator.',
      messages: [
        { role: 'user', content: 'Check my machine' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'c1', name: 'search_notes', arguments: { query: 'ts' } }],
        },
        {
          role: 'tool',
          toolName: 'search_notes',
          toolCallId: 'c1',
          content: JSON.stringify({ count: 0, notes: [] }),
        },
      ],
      tools: [
        {
          name: 'probe_environment',
          description: 'Detect CLIs',
          parameters: { type: 'object', properties: {} },
        },
      ],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/models/gemini-2.5-flash:generateContent');
    expect(url).not.toContain('test-secret-key');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe(
      'test-secret-key',
    );

    const parsedBody = JSON.parse(String(init.body)) as {
      tools: Array<{ functionDeclarations: Array<{ name: string }> }>;
      contents: Array<{ role: string; parts: Array<Record<string, unknown>> }>;
    };
    expect(parsedBody.tools[0]?.functionDeclarations[0]?.name).toBe(
      'probe_environment',
    );
    expect(parsedBody.contents[2]?.role).toBe('user');
    expect(parsedBody.contents[2]?.parts[0]).toHaveProperty('functionResponse');

    expect(result.text).toBe('Checking environment first.');
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]?.name).toBe('probe_environment');
    expect(result.usage).toEqual({ promptTokens: 120, completionTokens: 25 });
  });

  it('surfaces clean error messages on non-200 API responses', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({
        error: { code: 403, message: 'API key not valid.' },
      }),
    }) as unknown as typeof fetch;

    const provider = new GeminiProvider('bad-key', 'gemini-2.5-flash');
    await expect(
      provider.complete({
        systemPrompt: 'test',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
      }),
    ).rejects.toThrow('Gemini API request failed: API key not valid.');
  });
});
