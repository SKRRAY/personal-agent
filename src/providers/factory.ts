/**
 * @file src/providers/factory.ts
 * @description 大模型提供方工厂（Provider Factory）：根据配置决定运行时启用哪一个 LLMProvider。
 */

import type { AppConfig } from '../config.js';
import { GeminiProvider } from './gemini.js';
import { MockProvider } from './mock.js';
import type { LLMProvider } from './types.js';

/**
 * 根据 `.env` 解析出的 `AppConfig` 创建对应的大模型提供方实例。
 *
 * 路由决策规则：
 * 1. `LLM_PROVIDER=mock`   -> 强制使用本地零成本 `MockProvider`（适合离线开发或调试 SSE/数据库）
 * 2. `LLM_PROVIDER=gemini` -> 强制使用 `GeminiProvider`（如果没填 `GEMINI_API_KEY` 会立刻抛错提醒）
 * 3. `LLM_PROVIDER=auto`   -> 智能判断：只要 `.env` 填了 `GEMINI_API_KEY` 就走真实 Gemini，否则平滑回退到 Mock
 *
 * @param config 启动期由 `loadConfig()` 校验后的配置对象
 * @returns 实现 `LLMProvider` 接口的具体实例
 */
export function createProvider(config: AppConfig): LLMProvider {
  // 分支 1：显式强制本地 Mock 模式
  if (config.llmProvider === 'mock') {
    return new MockProvider();
  }

  // 分支 2：显式强制 Gemini 模式（缺少 Key 时由 GeminiProvider 构造函数抛错拦截）
  if (config.llmProvider === 'gemini') {
    return new GeminiProvider(config.geminiApiKey, config.geminiModel);
  }

  // 分支 3：auto 自动模式——有 Key 用真模型，没 Key 降级到 Mock，保证 clone 仓库后零配置也能立刻跑起来
  if (config.geminiApiKey.trim()) {
    return new GeminiProvider(config.geminiApiKey, config.geminiModel);
  }

  return new MockProvider();
}
