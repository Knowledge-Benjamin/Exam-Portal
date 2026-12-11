import * as dotenv from 'dotenv';
dotenv.config();

function clean(val: string | undefined): string {
  if (!val) return '';
  let cleaned = val.trim();
  // Strip accidental "VARIABLE_NAME=" prefix from pasting full lines into hosting dashboards
  cleaned = cleaned.replace(/^[A-Z0-9_]+=\s*/i, '');
  // Strip surrounding quotes
  cleaned = cleaned.replace(/^["']|["']$/g, '').trim();
  return cleaned;
}

function required(key: string): string {
  const raw = process.env[key];
  const val = clean(raw);
  if (!val) {
    console.error(`[FATAL] Missing required environment variable: ${key}`);
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return val;
}

function requiredSecret(key: string): string {
  const val = required(key);
  if (val.length < 32) {
    throw new Error(`Environment variable ${key} must be at least 32 characters long`);
  }
  return val;
}

function optional(key: string, fallback: string): string {
  const raw = process.env[key];
  if (!raw) return fallback;
  const cleaned = clean(raw);
  return cleaned || fallback;
}

const jwtSecrets = {
  JWT_ACCESS_SECRET: requiredSecret('JWT_ACCESS_SECRET'),
  JWT_REFRESH_SECRET: requiredSecret('JWT_REFRESH_SECRET'),
  JWT_EXAM_SECRET: requiredSecret('JWT_EXAM_SECRET'),
  SSO_JWT_SECRET: requiredSecret('SSO_JWT_SECRET'),
};

if (new Set(Object.values(jwtSecrets)).size !== Object.keys(jwtSecrets).length) {
  throw new Error('JWT and SSO secrets must be unique; configure a separate secret for each token type');
}

export const env = {
  NODE_ENV: optional('NODE_ENV', 'development'),
  PORT: parseInt(optional('PORT', '5000'), 10),
  DATABASE_URL: required('DATABASE_URL'),
  ...jwtSecrets,
  SEB_CONFIG_KEY: optional('SEB_CONFIG_KEY', 'STRICT'),
  CORS_ORIGIN: optional('CORS_ORIGIN', 'http://localhost:5173'),
  UPLOAD_DIR: optional('UPLOAD_DIR', 'uploads'),
  MAX_FILE_SIZE_MB: parseInt(optional('MAX_FILE_SIZE_MB', '50'), 10),
  COOKIE_DOMAIN: optional('COOKIE_DOMAIN', 'localhost'),
  GOOGLE_OAUTH_CLIENT_ID: optional('GOOGLE_OAUTH_CLIENT_ID', ''),
  GOOGLE_OAUTH_CLIENT_SECRET: optional('GOOGLE_OAUTH_CLIENT_SECRET', ''),
  GOOGLE_OAUTH_REDIRECT_URI: optional('GOOGLE_OAUTH_REDIRECT_URI', ''),
  ERP_WEBHOOK_URL: optional('ERP_WEBHOOK_URL', ''),
  ERP_BASE_URL: optional('ERP_BASE_URL', ''),
  ERP_DATABASE_URL: optional('ERP_DATABASE_URL', ''),
  ERP_WEBHOOK_SECRET: optional('ERP_WEBHOOK_SECRET', ''),
  isProd: optional('NODE_ENV', 'development') === 'production',
} as const;
