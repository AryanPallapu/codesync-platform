import { createApp } from './app.ts';
import { loadConfig } from './config.ts';

const config = loadConfig();
const { http } = await createApp(config);
await http.listen({ port: config.PORT, host: '0.0.0.0' });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    http.log.info({ signal }, 'shutting down');
    http.close().then(
      () => process.exit(0),
      (error: unknown) => {
        http.log.error({ err: error }, 'shutdown failed');
        process.exit(1);
      },
    );
  });
}
