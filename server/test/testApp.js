import express from 'express';
import { attachUser } from '../middleware/auth.js';
import authRouter from '../routes/auth.js';
import reportsRouter from '../routes/reports.js';
import workflowRouter from '../routes/workflow.js';
import topologyRouter from '../routes/topology.js';

export function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(attachUser);

  // Mock Socket.IO instance for event emitting
  const mockIo = {
    emit: (_event, _data) => {},
  };

  app.get('/api/health', (_req, res) => res.json({ ok: true, time: Date.now() }));
  app.use('/api/auth', authRouter);
  app.use('/api/reports', reportsRouter(mockIo));
  app.use('/api/workflow', workflowRouter(mockIo));
  app.use('/api/topology', topologyRouter);

  // Error handler
  app.use((err, _req, res, _next) => {
    const status = err.status || 400;
    res.status(status).json({ error: err.message || 'Unexpected server error' });
  });

  return app;
}
