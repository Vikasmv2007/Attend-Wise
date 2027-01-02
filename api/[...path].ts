import express from 'express';
import { apiRouter } from '../src/routes/api.ts';

// Vercel's file-based function entrypoint; no app.listen() and no Vite dev middleware.
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=(self)');
  next();
});
app.use(express.json({ limit: '25mb' }));
app.use('/api', apiRouter);
app.use(apiRouter);
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('API request failed', err);
  res.status(500).json({ error: 'Server error processing API request' });
});
export default app;
