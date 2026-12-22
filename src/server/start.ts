import { serve } from '@hono/node-server';
import { createRuntime } from '../runtime.js';
import { createApp } from './app.js';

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

// Execute when run directly via `tsx src/server/start.ts`
const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('start.ts') || process.argv[1].endsWith('start.js'));

if (isDirectRun) {
  startServer();
}
