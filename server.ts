import http from 'node:http';
import path from 'node:path';
import express from 'express';
import dotenv from 'dotenv';
import { closeCloudPool, flushCloudSync, hydrateDatabaseFromCloud, isCloudDbConfigured } from './server/cloudDb.ts';
import { getDb, resolveDbPath } from './server/db.ts';
import { createApiRouter } from './server/api.ts';
import { realtimeHub } from './services/realtime.ts';
import { startPersistentScheduler } from './services/task-engine/scheduler.ts';

dotenv.config();

async function bootstrap() {
  const app = express();
  app.set('trust proxy', 1);

  // Body parsing with sensible limits
  app.use(express.json({ limit: '2mb' }));

  const dbPath = resolveDbPath();
  await hydrateDatabaseFromCloud(dbPath);
  const db = getDb();
  await flushCloudSync();

  app.use('/api', createApiRouter(db));

  // Health probe (used by Render & Keep-Alive monitors)
  app.get('/healthz', (_req, res) => {
    res.json({
      status: 'ok',
      cloudDb: isCloudDbConfigured(),
      timestamp: new Date().toISOString(),
    });
  });

  const server = http.createServer(app);
  realtimeHub.attach(server, db);
  startPersistentScheduler(db);

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir, { maxAge: '7d' }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  server.listen(port, '0.0.0.0', () => {
    console.log(`AI Automation Platform running on http://0.0.0.0:${port}`);
  });

  const gracefulShutdown = async () => {
    await closeCloudPool();
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', gracefulShutdown);
  process.on('SIGINT', gracefulShutdown);
}

bootstrap().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
