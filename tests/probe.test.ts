import { describe, expect, it } from 'vitest';
import { probeEnvironment } from '../src/probe/environment.js';

describe('Environment Probe', () => {
  it('detects git, CLI engines, and respects API key presence without leaking secrets', async () => {
    const report = await probeEnvironment({
      GEMINI_API_KEY: 'fake-gemini-key-for-test',
      OPENAI_API_KEY: '',
      ANTHROPIC_API_KEY: '',
    });

    expect(report.nodeVersion).toBe(process.version);
    expect(report.cliEngines.map((e) => e.binary)).toEqual(
      expect.arrayContaining(['codex', 'agy', 'claude', 'git', 'playwright']),
    );

    const gitEngine = report.cliEngines.find((e) => e.binary === 'git');
    expect(gitEngine?.available).toBe(true);

    const gemini = report.apiProviders.find((p) => p.envVar === 'GEMINI_API_KEY');
    expect(gemini?.configured).toBe(true);
    expect(JSON.stringify(report)).not.toContain('fake-gemini-key-for-test');
    expect(report.recommendations.chat).toBe('gemini-api');
  });

  it('falls back to mock recommendation when no API keys are set', async () => {
    const report = await probeEnvironment({});
    expect(report.recommendations.chat).toContain('mock');
  });
});
