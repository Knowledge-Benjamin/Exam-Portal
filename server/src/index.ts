import 'dotenv/config';
import express from 'express';
import http from 'http';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { Server as SocketIOServer } from 'socket.io';

import { env } from './config/env';
import { runMigrations } from './db/db';
import { apiLimiter } from './middleware/rateLimiter';
import { sanitizeInput } from './middleware/sanitize';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';

import authRouter from './routes/auth';
import examsRouter from './routes/exams';
import questionsRouter from './routes/questions';
import submissionsRouter from './routes/submissions';
import sebRouter from './routes/seb';
import webhooksRouter from './routes/webhooks';

import { registerSocketHandlers } from './socket/handlers';
import { examScheduler } from './services/examScheduler';

const app = express();
const httpServer = http.createServer(app);

// ─── Socket.io ───────────────────────────────────────────────────────────────

const io = new SocketIOServer(httpServer, {
  path: '/api/socket.io',
  maxHttpBufferSize: 2 * 1024 * 1024,
  cors: {
    origin: env.CORS_ORIGIN,
    credentials: true,
  },
});

registerSocketHandlers(io);

// ─── Global Middleware ───────────────────────────────────────────────────────

app.set('trust proxy', 1);

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  }),
);

app.use(
  cors({
    origin: env.CORS_ORIGIN,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'x-exam-token',
      'x-safeexambrowser-requesthash',
      'x-safeexambrowser-configkeyhash',
      'x-join-request-token',
      'x-join-student-name',
      'x-join-student-reg-number',
      'x-requested-with',
      'Accept',
    ],
  }),
);

app.use(express.json({ 
  limit: '2mb',
  verify: (req: any, _res, buf) => { req.rawBody = buf.toString(); }
}));
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());
app.use(sanitizeInput);
app.use('/api', apiLimiter);

// ─── Static: Uploaded PDFs ───────────────────────────────────────────────────
// PDFs are now streamed via the /api/exams/:id/pdf/download endpoint using Google Drive

// ─── Routes ──────────────────────────────────────────────────────────────────

app.use('/api/auth', authRouter);
app.use('/api/exams', examsRouter);
app.use('/api/exams/:examId/questions', questionsRouter);
app.use('/api/submissions', submissionsRouter);
app.use('/api/webhooks', webhooksRouter);
app.use('/seb', sebRouter);

// ─── Health Check ────────────────────────────────────────────────────────────

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ─── Error Handling ──────────────────────────────────────────────────────────

app.use(notFoundHandler);
app.use(errorHandler);

// ─── Start ───────────────────────────────────────────────────────────────────

// ─── Bootstrap ───────────────────────────────────────────────────────────────

async function bootstrap() {
  // Run all pending Drizzle migrations before accepting traffic.
  // Already-applied migrations are skipped automatically.
  try {
    await runMigrations();
  } catch (err: any) {
    console.warn('[db] Migration note during bootstrap — server continuing startup:', err?.message || err);
  }

  httpServer.listen(env.PORT, '0.0.0.0', () => {
    console.log(`[server] Running on port ${env.PORT} (0.0.0.0) (${env.NODE_ENV})`);
    console.log(`[server] CORS origin: ${env.CORS_ORIGIN}`);
    console.log(`[server] SEB validation: ${env.isProd || env.SEB_CONFIG_KEY === 'STRICT' ? 'HMAC enabled' : 'header-presence only'}`);

    // Initialize event-driven exam closure timers (zero periodic database polling)
    examScheduler.init(io).catch((err) => {
      console.error('[server] Failed to initialize exam scheduler:', err);
    });
  });
}

bootstrap();

export { app, httpServer, io };
