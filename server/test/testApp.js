import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { load as loadYaml } from 'js-yaml';
import swaggerUi from 'swagger-ui-express';
import { fileURLToPath } from 'node:url';
import { attachUser } from '../middleware/auth.js';
import { requestContext } from '../middleware/requestContext.js';
import { renderMetrics, metricsContentType } from '../lib/metrics.js';
import authRouter from '../routes/auth.js';
import reportsRouter from '../routes/reports.js';
import telemetryRouter from '../routes/telemetry.js';
import workflowRouter from '../routes/workflow.js';
import topologyRouter from '../routes/topology.js';
import iotRouter from '../routes/iot.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadSpec() {
  const file = path.join(__dirname, '..', '..', 'docs', 'openapi.yaml');
  if (fs.existsSync(file)) return loadYaml(fs.readFileSync(file, 'utf8'));
  return { openapi: '3.1.0', info: { title: 'RoadGuard API', version: '1.0.0' }, paths: {} };
}

export function createTestApp() {
  const app = express();
  app.use(requestContext);
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(attachUser);

  // Mock Socket.IO instance capturing emitted events
  const mockIo = {
    emitted: [],
    emit(event, data) {
      this.emitted.push({ event, data });
    },
  };
  app.locals.mockIo = mockIo;

  const spec = loadSpec();
  app.get('/api/health', (_req, res) => res.json({ ok: true, time: Date.now() }));
  app.get('/metrics', async (_req, res) => {
    res.setHeader('Content-Type', metricsContentType());
    res.send(await renderMetrics());
  });
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(spec));

  app.use('/api/auth', authRouter);
  app.use('/api/reports', reportsRouter(mockIo));
  app.use('/api/telemetry', telemetryRouter(mockIo));
  app.use('/api/workflow', workflowRouter(mockIo));
  app.use('/api/topology', topologyRouter);
  app.use('/api/iot', iotRouter(mockIo));

  app.use((err, req, res, _next) => {
    const status = err.status || 400;
    res.status(status).json({ error: err.message || 'Unexpected server error', requestId: req.id || null });
  });

  return app;
}
