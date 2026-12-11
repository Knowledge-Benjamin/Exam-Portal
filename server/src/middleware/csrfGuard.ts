import { Request, Response, NextFunction } from 'express';
import { env } from '../config/env';

export function requireTrustedJsonOrigin(req: Request, res: Response, next: NextFunction): void {
  const origin = req.get('origin');

  if (!origin || !req.is('application/json')) {
    res.status(403).json({ error: 'Request origin or content type is not allowed.' });
    return;
  }

  try {
    if (new URL(origin).origin !== new URL(env.CORS_ORIGIN).origin) {
      res.status(403).json({ error: 'Request origin is not allowed.' });
      return;
    }
  } catch {
    res.status(403).json({ error: 'Request origin is not allowed.' });
    return;
  }

  next();
}
