import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import fs from 'node:fs';
import path from 'node:path';
import { load as loadYaml } from 'js-yaml';
import swaggerUi from 'swagger-ui-express';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { Server as SocketIOServer } from 'socket.io';

import { initDB } from './db.js';
import { attachUser } from './middleware/auth.js';
import { requestContext } from './middleware/requestContext.js';
import { UPLOAD_DIR } from './upload.js';
import { getRedisClient, getRedisStatus } from './lib/redisClient.js';
import { getCacheMetrics } from './lib/localityCache.js';
import { logger } from './lib/logger.js';
import { renderMetrics, metricsContentType } from './lib/metrics.js';

import authRouter from './routes/auth.js';
import reportsRouter from './routes/reports.js';
import telemetryRouter from './routes/telemetry.js';
import fleetRouter from './routes/fleet.js';
import workflowRouter from './routes/workflow.js';
import notificationsRouter from './routes/notifications.js';
import activityRouter from './routes/activity.js';
import settingsRouter from './routes/settings.js';
import statsRouter from './routes/stats.js';
import topologyRouter from './routes/topology.js';
import iotRouter from './routes/iot.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 4000;
const CORS_ORIGIN = process.env.CORS_ORIGIN || 'http://localhost:5173';
const ALLOWED_ORIGINS = CORS_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean);
const corsOriginOption = ALLOWED_ORIGINS.includes('*') ? true : ALLOWED_ORIGINS.length === 1 ? ALLOWED_ORIGINS[0] : ALLOWED_ORIGINS;
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || (process.env.NODE_ENV === 'production' ? '' : 'roadguard123');
const JWT_SECRET = process.env.JWT_SECRET || '';
if (process.env.NODE_ENV === 'production' && (!JWT_SECRET || JWT_SECRET.length < 32)) {
  throw new Error('Set JWT_SECRET to a random secret of at least 32 characters in production.');
}
if (process.env.NODE_ENV === 'production' && (!process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD === 'roadguard123')) {
  throw new Error('Set a unique ADMIN_PASSWORD in production.');
}

function loadOpenApiSpec() {
  const candidates = [
    path.join(__dirname, 'docs', 'openapi.yaml'),
    path.join(__dirname, '..', 'docs', 'openapi.yaml'),
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) {
      const raw = fs.readFileSync(file, 'utf8');
      return { raw, spec: loadYaml(raw) };
    }
  }
  return { raw: '', spec: { openapi: '3.1.0', info: { title: 'RoadGuard API', version: '1.0.0' }, paths: {} } };
}

async function main() {
  await initDB({ adminUsername: ADMIN_USERNAME, adminPassword: ADMIN_PASSWORD });
  getRedisClient();

  const app = express();
  const httpServer = createServer(app);
  const io = new SocketIOServer(httpServer, { cors: { origin: corsOriginOption } });

  // Security headers (CSP adjusted so Swagger UI at /api/docs renders cleanly)
  app.use(helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
        // Map tiles and road geometry the web app fetches from the browser
        connectSrc: [
          "'self'",
          'https://server.arcgisonline.com',
          'https://tile.googleapis.com',
          'https://overpass.kumi.systems',
          'https://overpass.private.coffee',
          'https://maps.mail.ru',
        ],
      },
    },
  }));
  app.use(cors({
    origin: corsOriginOption,
    exposedHeaders: ['X-Request-ID', 'X-Cache', 'X-Cache-Store', 'X-Cache-TTL', 'X-Failover', 'X-Idempotent-Replay', 'ETag', 'RateLimit-Remaining', 'Retry-After'],
  }));
  app.use(requestContext);
  app.use(express.json());
  app.use(attachUser);
  app.use('/uploads', express.static(UPLOAD_DIR));
  app.use(express.static(path.join(__dirname, 'public')));
  // Built web app (present in the Docker image; Vite serves it in local dev)
  const webDir = path.join(__dirname, 'web');
  app.use(express.static(webDir));

  const { raw: openApiYaml, spec: openApiSpec } = loadOpenApiSpec();

  app.get('/api/health', (_req, res) => res.json({
    ok: true,
    time: Date.now(),
    redis: getRedisStatus(),
    cache: getCacheMetrics(),
  }));

  app.get('/metrics', async (_req, res) => {
    res.setHeader('Content-Type', metricsContentType());
    res.send(await renderMetrics());
  });

  app.get('/api/openapi.yaml', (_req, res) => {
    res.setHeader('Content-Type', 'application/yaml');
    res.send(openApiYaml);
  });
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec, { customSiteTitle: 'RoadGuard OpenAPI 3.1 Docs' }));

  app.use('/api/auth', authRouter);
  app.use('/api/reports', reportsRouter(io));
  app.use('/api/telemetry', telemetryRouter(io));
  app.use('/api/fleet', fleetRouter(io));
  app.use('/api/workflow', workflowRouter(io));
  app.use('/api/notifications', notificationsRouter(io));
  app.use('/api/activity', activityRouter);
  app.use('/api/settings', settingsRouter(io));
  app.use('/api/stats', statsRouter);
  app.use('/api/topology', topologyRouter);
  app.use('/api/iot', iotRouter(io));

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  app.get(/^(?!\/uploads\/).*/, (_req, res, next) => {
    res.sendFile(path.join(webDir, 'index.html'), (err) => err && next());
  });

  app.use((err, req, res, _next) => {
    (req.log || logger).error({ err }, 'unhandled request error');
    const status = err.status || 400;
    res.status(status).json({ error: err.message || 'Unexpected server error', requestId: req.id || null });
  });

  io.on('connection', (socket) => {
    socket.emit('system:online', { time: Date.now() });
  });

  httpServer.listen(PORT, () => {
    logger.info(
      {
        port: Number(PORT),
        docsUrl: `http://localhost:${PORT}/api/docs`,
        metricsUrl: `http://localhost:${PORT}/metrics`,
        mobileUrl: `http://localhost:${PORT}/mobile.html`,
        redis: getRedisStatus().mode,
      },
      'RoadGuard API gateway started'
    );
    if (process.env.NODE_ENV !== 'production') {
      logger.info({ adminUsername: ADMIN_USERNAME }, 'development admin login enabled (set ADMIN_PASSWORD in server/.env)');
    }
  });
}

main().catch((err) => {
  logger.fatal({ err }, 'Failed to start RoadGuard API');
  process.exit(1);
});
