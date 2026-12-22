import type { AppConfig } from '../config.js';
import { GeminiProvider } from './gemini.js';
import { MockProvider } from './mock.js';
import type { LLMProvider } from './types.js';

/**
 * Selects the active LLM provider based on configuration.
 * - `gemini`: forces GeminiProvider (throws if GEMINI_API_KEY is missing)
 * - `mock`: forces MockProvider
 * - `auto`: uses GeminiProvider when GEMINI_API_KEY is present, otherwise falls back to MockProvider
 */
export function createProvider(config: AppConfig): LLMProvider {
  if (config.llmProvider === 'mock') {
    return new MockProvider();
  }

  if (config.llmProvider === 'gemini') {
    return new GeminiProvider(config.geminiApiKey, config.geminiModel);
  }

  if (config.geminiApiKey.trim()) {
    return new GeminiProvider(config.geminiApiKey, config.geminiModel);
  }

  return new MockProvider();
}
