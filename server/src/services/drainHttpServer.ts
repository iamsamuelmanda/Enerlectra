import type { Server } from 'node:http';

/** Stop accepting requests, then let current responses finish before shutdown. */
export function drainHttpServer(server: Server): Promise<void> {
  return new Promise(resolve => {
    server.close(() => resolve());
    server.closeIdleConnections?.();
  });
}
