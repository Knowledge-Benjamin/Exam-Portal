import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import multer from 'multer';
import { env } from '../config/env';
import fs from 'fs';

export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      res.status(400).json({ error: 'File size exceeds the allowed limit.' });
      return;
    }
    res.status(400).json({ error: err.message || 'File upload failed.' });
    return;
  }

  const isZodError = err instanceof ZodError || (err && (err as any).name === 'ZodError');
  if (isZodError) {
    const zodErr = err as ZodError;
    res.status(400).json({
      error: 'Validation failed',
      details: zodErr.errors ? zodErr.errors.map((e) => ({
        field: e.path.join('.'),
        message: e.message,
      })) : [],
    });
    return;
  }

  const isAppError = err instanceof AppError || (err && (err as any).name === 'AppError');
  if (isAppError) {
    const appErr = err as AppError;
    res.status(appErr.statusCode || 400).json({ error: appErr.message });
    return;
  }

  // Handle file validation / filter errors gracefully
  if (err instanceof Error && (err.message.includes('PDF') || err.message.includes('file') || err.message.includes('File') || err.message.includes('upload') || err.message.includes('Google Drive'))) {
    res.status(400).json({ error: err.message });
    return;
  }

  // Always log unexpected errors so they can be debugged in prod logs
  console.error('[Unhandled Error]', err);
  try {
    require('fs').appendFileSync('error.log', new Date().toISOString() + ' - ' + (err instanceof Error ? err.stack : JSON.stringify(err)) + '\n');
  } catch (e) { }

  res.status(500).json({ error: 'An unexpected error occurred' });
}

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({ error: `Route ${req.method} ${req.path} not found` });
}
