import { serve } from '@hono/node-server';
import { createRuntime } from '../runtime.js';
import { createApp } from './app.js';

/**
 * 后端服务启动入口：
 * 1. 调用 `createRuntime()` 完成配置加载、SQLite 打开与自动建表迁移；
 * 2. 挂载 Hono 路由并开始监听端口；
 * 3. 监听 Ctrl+C（SIGINT）和容器停止信号（SIGTERM），做“优雅停机（Graceful Shutdown）”：
 *    先停掉新请求，再安全关闭 SQLite 连接，避免强制杀进程导致数据没落盘。
 */
export function startServer(): void {
  const runtime = createRuntime();
  const app = createApp(runtime);

  const server = serve(
    {
      fetch: app.fetch,
      hostname: runtime.config.host,
      port: runtime.config.port,
    },
    (info) => {
      console.log(
        `[personal-agent] listening on http://${info.address}:${info.port}`,
      );
      console.log(
        `[personal-agent] provider=${runtime.provider.name} model=${runtime.provider.model}`,
      );
      console.log(
        `[personal-agent] sqlite=${runtime.config.databasePath}`,
      );
    },
  );

  const shutdown = () => {
    server.close(() => {
      runtime.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

// 仅当直接运行本文件（如 `pnpm dev` / `pnpm server`）时才自动启动；
// 被 CLI（`pnpm cli serve`）导入时由 CLI 主动调用 `startServer()`
const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('start.ts') || process.argv[1].endsWith('start.js'));

if (isDirectRun) {
  startServer();
}
