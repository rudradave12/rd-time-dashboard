import express, { Express } from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { healthRouter } from './routes/health.js';
import { dashboardRouter } from './routes/dashboard.js';
import { pricingRouter } from './routes/pricing.js';
import { sessionsRouter } from './routes/sessions.js';
import { bookingsRouter } from './routes/bookings.js';
import { displayRouter } from './routes/display.js';
import { historyRouter } from './routes/history.js';
import { conflictsRouter } from './routes/conflicts.js';
import { syncRouter } from './routes/sync.js';
import { authRouter } from './routes/auth.js';
import { publicDisplayRouter } from './routes/publicDisplay.js';
import { requireDashboardAccess } from './middleware/dashboardAccess.js';
import { config } from './config/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function createRateLimiter(options: {
  readonly windowMs: number;
  readonly maxRequests: number;
  readonly code: string;
  readonly message: string;
}) {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const now = Date.now();
    if (buckets.size > 2000) {
      for (const [k, v] of buckets.entries()) {
        if (v.resetAt <= now) buckets.delete(k);
      }
    }
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const current = buckets.get(key);
    if (!current || current.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }
    current.count += 1;
    if (current.count > options.maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        error: options.message,
        code: options.code,
        retryAfterSeconds,
      });
      return;
    }
    next();
  };
}

export function createApp(): Express {
  const app = express();

  const authRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 60,
    code: 'AUTH_RATE_LIMITED',
    message: 'Too many authentication/session requests. Please wait a moment and retry.',
  });
  const apiRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 300,
    code: 'API_RATE_LIMITED',
    message: 'Too many API requests from this client. Please slow down briefly.',
  });

  // Cloudflare Tunnel terminates public HTTPS at Cloudflare and forwards a
  // trusted request to this local service. Keep this disabled for normal LAN
  // operation so clients cannot spoof proxy headers on the shop network.
  if (config.trustedProxy) {
    app.set('trust proxy', 1);
  }

  // Middleware
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (config.tls.enabled) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });
  app.use(cors({
    origin: config.allowedOrigins.length > 0 ? config.allowedOrigins : false,
    credentials: false,
  }));
  app.use(express.json({ limit: '256kb' }));
  app.use(express.urlencoded({ extended: true }));

  // API Routes
  // Health and readiness stay public for container orchestrators and capability probes.
  app.use('/api', healthRouter);
  app.use('/api/auth', authRateLimiter, authRouter);
  // TV display reads remain public; all booking and configuration writes still
  // pass through Firebase or the legacy server-side protection below.
  app.use('/api', apiRateLimiter, publicDisplayRouter);
  app.use('/api', apiRateLimiter, requireDashboardAccess);
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/pricing', pricingRouter);
  app.use('/api/sessions', sessionsRouter);
  app.use('/api/bookings', bookingsRouter);
  app.use('/api/display', displayRouter);
  app.use('/api/history', historyRouter);
  app.use('/api/conflicts', conflictsRouter);
  app.use('/api/sync', syncRouter);
  app.use('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.', code: 'NOT_FOUND' });
  });

  // Serve static client bundle if available (allows tablet/phone direct access on port 3001)
  const clientDistPath = path.resolve(__dirname, '../../client/dist');
  if (fs.existsSync(clientDistPath)) {
    app.use(express.static(clientDistPath));

    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) {
        return next();
      }
      res.sendFile(path.join(clientDistPath, 'index.html'));
    });
  } else {
    // Root endpoint fallback info if client dist is not yet built
    app.get('/', (_req, res) => {
      res.json({
        name: 'RD DASHBOARD LOCAL SERVER',
        status: 'running',
        endpoints: {
          health: '/api/health',
          dashboardSummary: '/api/dashboard/summary',
          setups: '/api/dashboard/setups',
          pricing: '/api/pricing',
          activeSessions: '/api/sessions/active',
        },
      });
    });
  }

  return app;
}
