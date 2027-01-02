import express from 'express';
import { apiRouter } from '../src/routes/api.ts';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=(self)');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  next();
});

app.use(express.json({ limit: '25mb' }));
app.use('/api', apiRouter);
app.use('/api', (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status =
    err && typeof err === 'object' && 'status' in err && typeof err.status === 'number'
      ? err.status
      : 500;
  const safeStatus = status >= 400 && status < 500 && status !== 403 ? status : 500;
  if (safeStatus >= 500) {
    console.error('Unhandled API middleware error:', err);
  }
  const message =
    safeStatus < 500 && err instanceof Error
      ? err.message
      : 'Server error processing API request';
  res.status(safeStatus).json({ error: message });
});

export default app;
