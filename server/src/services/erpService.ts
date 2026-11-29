import crypto from 'crypto';
import { env } from '../config/env';
import { db } from '../db/db';
import { exams } from '../db/schema';
import { eq } from 'drizzle-orm';
import { AppError } from '../middleware/errorHandler';
import { generateConfigKey } from '../utils/sebKey';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function signPayload(body: string): string {
  return crypto.createHmac('sha256', env.ERP_WEBHOOK_SECRET).update(body).digest('hex');
}

function getCleanWebhookBaseUrl(): string {
  let url = (env.ERP_WEBHOOK_URL || '')
    .trim()
    .replace(/^[A-Z0-9_]+=\s*/i, '')
    .replace(/^["']|["']$/g, '')
    .replace(/\/+$/, '');
  return url;
}

async function postToERP(path: string, payload: object): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  const webhookBase = getCleanWebhookBaseUrl();
  if (!webhookBase) {
    console.warn('[erpService] ERP_WEBHOOK_URL not configured — skipping push');
    return { ok: false, error: 'ERP_WEBHOOK_URL not configured' };
  }

  const body = JSON.stringify(payload);
  const signature = signPayload(body);
  const url = `${webhookBase}${path}`;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-ERP-Signature': signature,
      },
      body,
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      console.error(`[erpService] POST ${url} failed: ${res.status}`, data);
      return { ok: false, error: `ERP returned ${res.status}` };
    }

    return { ok: true, data };
  } catch (err: any) {
    console.error(`[erpService] POST ${url} error:`, err.message);
    return { ok: false, error: err.message };
  }
}

// ─── PIN Verification ─────────────────────────────────────────────────────────

/**
 * Verify a student's one-time Exam PIN against the ERP.
 * Returns the student's registration number if valid.
 */
export async function verifyStudentPin(pin: string): Promise<{ studentRegNumber: string; studentName: string }> {
  const webhookBase = getCleanWebhookBaseUrl();
  if (!webhookBase) {
    throw new AppError(503, 'ERP integration is not configured on this server.');
  }

  const body = JSON.stringify({ pin });
  const signature = signPayload(body);
  const url = `${webhookBase}/verify-pin`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-ERP-Signature': signature,
    },
    body,
  });

  if (res.status === 404 || res.status === 400) {
    throw new AppError(401, 'Invalid or expired Exam PIN. Please generate a new one from the student portal.');
  }

  if (!res.ok) {
    throw new AppError(502, 'Could not verify PIN with the ERP. Please try again.');
  }

  const raw = (await res.json()) as any;
  const studentRegNumber = raw.studentRegNumber || raw.data?.studentRegNumber;
  const studentName = raw.studentName || raw.data?.studentName;

  if (!studentRegNumber) {
    throw new AppError(500, 'ERP verified PIN but did not return student registration number.');
  }

  return { studentRegNumber, studentName: studentName || 'Student' };
}

// ─── Push Published Exam to ERP ───────────────────────────────────────────────

/**
 * Generate a binary .seb config file for an exam.
 * SEB config files are plist XML files compressed with zlib then base64-encoded
 * with the configFileEncryptionType=0 (unencrypted / password-free) approach.
 *
 * The sebConfigKey is the SHA256 hash of the plist XML content.
 * We store that hash in the DB so the sebGuard can verify SEB requests later.
 */
export async function generateAndPushSEBFile(examId: string): Promise<{ sebConfigKey: string; sebFileBase64: string }> {
  const [exam] = await db.select().from(exams).where(eq(exams.id, examId));
  if (!exam) throw new AppError(404, 'Exam not found');
  if (exam.status !== 'active') throw new AppError(400, 'Exam must be published (active) before generating a SEB file');
  if (!exam.sebExamToken) throw new AppError(400, 'Exam token missing — republish the exam first');

  const gateUrl = `${env.CORS_ORIGIN}/exam-join/${exam.sebExamToken}`;
  const s = (exam.sebSettings ?? {}) as Record<string, unknown>;

  // ── Merge teacher overrides on top of secure defaults ──────────────────────
  const sebConfig: Record<string, unknown> = {
    startURL: gateUrl,
    sendBrowserExamKey: true,
    browserExamKeyAllowedURLFilter: `${new URL(gateUrl).origin}/*`,

    // Display / anti-cheat (teacher can override via sebSettings)
    allowedDisplays:     s.allowedDisplays     ?? 1,
    internalDisplayOnly: s.internalDisplayOnly  ?? true,

    // Quit / UI
    allowQuit:           s.allowQuit           ?? true,
    quitURLConfirm:      s.quitURLConfirm      ?? true,
    showTaskBar:         s.showTaskBar         ?? true,
    taskBarHeight:       s.taskBarHeight       ?? 40,
    showTime:            s.showTime            ?? true,
    showInputLanguage:   s.showInputLanguage   ?? true,

    // Browser behaviour
    enableBrowserWindowToolbar:  false,
    allowPreferencesWindow:      false,
    browserWindowAllowReload:    s.browserWindowAllowReload ?? true,
    newBrowserWindowAllowReload: true,
    newBrowserWindowByLinkPolicy: 2,
    openLinksInSameWindow: false,

    // App switching — teachers with permitted processes must have this enabled
    allowSwitchToApplications: Array.isArray(s.permittedProcesses) && (s.permittedProcesses as unknown[]).length > 0,
    allowFlashFullscreen: false,

    // File upload / download permissions inside Safe Exam Browser
    allowDownUploads: Boolean(exam.allowFileUpload),
    allowUploads: Boolean(exam.allowFileUpload),
    allowDownloads: false,
    chooseFileToUploadPolicy: 0,

    // Language / spelling
    allowSpellCheck:       s.allowSpellCheck       ?? false,
    allowDictionaryLookup: s.allowDictionaryLookup ?? false,

    // Session
    examSessionClearCookiesOnEnd: true,
    enableJava:    false,
    enablePlugIns: true,

    // Quit password (empty = no password required)
    hashedQuitPassword: s.hashedQuitPassword ?? '',
    cryptoIdentity: '',
    configFileEncryptionType: 0,

    // URL filtering
    URLFilterEnable:              s.URLFilterEnable ?? false,
    URLFilterEnableContentFilter: false,
  };

  // Permitted processes (external apps like VSCode, Word, etc.)
  const rawProcesses = Array.isArray(s.permittedProcesses) ? (s.permittedProcesses as Array<{
    executable: string;
    path?: string;
    title?: string;
    allowUserToChooseApp?: boolean;
    os?: number;
    autostart?: boolean;
    identifier?: string;
    originalName?: string;
    allowManualStart?: boolean;
    iconInTaskbar?: boolean;
    strongKill?: boolean;
  }>) : [];

  // Canonicalize permitted processes per official Safe Exam Browser spec
  // In SEB Windows enum: IntOSX = 0, IntWin = 1.
  const processes = rawProcesses.map((p) => {
    const isWindows = p.os === 1 || (p.os === undefined && (!p.executable || p.executable.toLowerCase().endsWith('.exe') || !p.executable.includes('/')));
    const os = p.os !== undefined ? p.os : (isWindows ? 1 : 0);
    const identifier = p.identifier || p.executable.replace(/\.[^/.]+$/, '');
    const originalName = p.originalName ??
      (p.executable.toLowerCase() === 'code.exe' ? 'electron.exe' : p.executable);
    return {
      active: true,
      allowManualStart: true,
      allowUserToChooseApp: p.allowUserToChooseApp !== false,
      autostart: p.autostart !== false,
      executable: p.executable,
      iconInTaskbar: true,
      identifier,
      originalName,
      os,
      path: (p.path ?? '').replace(/&#x5c;/gi, '\\'),
      runInBackground: false,
      strongKill: true,
      title: p.title ?? p.executable,
      windowHandlingMethod: 1,
    };
  });

  // Generate the official SEB Config Key per Safe Exam Browser specification
  const sebConfigKey = generateConfigKey({ ...sebConfig, permittedProcesses: processes });

  // Build a SEB-compatible plist XML
  const plistXml = buildSEBPlist({
    startURL: gateUrl,
    title: exam.title,
    allowFileUpload: exam.allowFileUpload,
    sebConfig,
    permittedProcesses: processes,
  });

  // SEB unencrypted config files (.seb) MUST follow the official Safe Exam Browser binary spec:
  // 1. 4-byte ASCII prefix: "plnd" (Plain Data indicator)
  // 2. Gzip-compressed stream (mtime=0 for deterministic output) containing the UTF-8 XML plist
  const zlib = await import('zlib');
  const gzipped = zlib.gzipSync(Buffer.from(plistXml, 'utf8'), { level: 9 });
  // Strip the gzip mtime bytes (bytes 4-7) so the binary is deterministic across calls
  gzipped.writeUInt32LE(0, 4);
  const sebBinary = Buffer.concat([Buffer.from('plnd', 'ascii'), gzipped]);
  const sebFileBase64 = sebBinary.toString('base64');

  // Persist the official sebConfigKey into the exam row so sebGuard can validate future requests
  await db.update(exams)
    .set({ sebConfigKey, updatedAt: new Date() })
    .where(eq(exams.id, examId));

  // Push to ERP so students can download the file from the student dashboard
  const pushResult = await postToERP('/exam-published', {
    examId: exam.id,
    erpCourseCode: exam.erpCourseCode,
    examTitle: exam.title,
    startTime: exam.startTime,
    endTime: exam.endTime,
    durationMinutes: exam.durationMinutes,
    sebFileBase64,
    sebConfigKey,
    gateUrl,
    allowFileUpload: exam.allowFileUpload ?? false,
    sebSettings: exam.sebSettings ?? {},
    assessmentType: exam.assessmentType ?? 'final_exam',
    weightPercentage: Number(exam.weightPercentage) || 60,
  });

  if (!pushResult.ok) {
    console.warn('[erpService] SEB file generated but ERP push failed:', pushResult.error);
    // Don't throw — return the file anyway so the teacher still gets it
  }

  return { sebConfigKey, sebFileBase64 };
}

// ─── Teacher Provisioning Push ────────────────────────────────────────────────

/**
 * Called when the ERP creates a new teacher account. Provisions the teacher
 * in the Exam Portal so they can log in and create exams immediately.
 * The ERP sends the teacher data; this function is the RECEIVER side.
 * (The actual reception is in the ERP webhook route in the exam portal)
 */
export async function pushTeacherToExamPortal(teacher: {
  fullName: string;
  email: string;
  tempPassword: string;
}): Promise<{ ok: boolean }> {
  const result = await postToERP('/teacher-provisioned', teacher);
  return { ok: result.ok };
}

// ─── Grade Push ───────────────────────────────────────────────────────────────

/**
 * Push final graded marks from the Exam Portal to the ERP.
 * Called after a teacher marks a submission.
 */
export async function pushGradeToERP(payload: {
  studentRegNumber: string;
  erpCourseCode: string;
  examId: string;
  marksAwarded: number;
  totalMarks: number;
  examTitle: string;
  assessmentType?: string;
  weightPercentage?: number;
}): Promise<void> {
  const result = await postToERP('/grade-submitted', payload);
  if (!result.ok) {
    console.warn('[erpService] Grade push to ERP failed:', result.error);
    // Non-fatal: grades can be re-synced manually
  }
}

// ─── Plist Builder ────────────────────────────────────────────────────────────

function buildSEBPlist(opts: {
  startURL: string;
  title: string;
  allowFileUpload?: boolean;
  sebConfig: Record<string, unknown>;
  permittedProcesses?: Array<{
    active?: boolean;
    executable: string;
    path?: string;
    title?: string;
    allowUserToChooseApp?: boolean;
    os?: number;
    autostart?: boolean;
    runInBackground?: boolean;
    windowHandlingMethod?: number;
    identifier?: string;
    originalName?: string;
    allowManualStart?: boolean;
    iconInTaskbar?: boolean;
    strongKill?: boolean;
  }>;
}): string {
  const { sebConfig: c, permittedProcesses = [] } = opts;

  // Helper: render a plist boolean
  const bool = (v: unknown, def: boolean) => (v !== undefined ? !!v : def) ? '<true/>' : '<false/>';
  // Helper: render a plist integer
  const int = (v: unknown, def: number) => `<integer>${typeof v === 'number' ? v : def}</integer>`;
  // Helper: render a plist string (with XML escaping)
  const str = (v: unknown, def = '') => `<string>${escapeXml(v !== undefined ? String(v) : def)}</string>`;

  // Build permittedProcesses plist array adhering to Safe Exam Browser specification
  const processesXml = permittedProcesses.length > 0
    ? `
  <key>permittedProcesses</key>
  <array>
${permittedProcesses.map((p) => `    <dict>
      <key>active</key>
      <true/>
      <key>allowManualStart</key>
      <true/>
      <key>allowUserToChooseApp</key>
      ${p.allowUserToChooseApp !== false ? '<true/>' : '<false/>'}
      <key>arguments</key>
      <array/>
      <key>autostart</key>
      ${p.autostart !== false ? '<true/>' : '<false/>'}
      <key>executable</key>
      <string>${escapeXml(p.executable)}</string>
      <key>iconInTaskbar</key>
      <true/>
      <key>identifier</key>
      <string>${escapeXml(p.identifier ?? p.executable.replace(/\.[^/.]+$/, ''))}</string>
      <key>originalName</key>
      <string>${escapeXml(p.originalName ?? p.executable)}</string>
      <key>os</key>
      <integer>${p.os ?? 1}</integer>
      <key>path</key>
      <string>${escapeXml(p.path ?? '')}</string>
      <key>runInBackground</key>
      <false/>
      <key>strongKill</key>
      <true/>
      <key>title</key>
      <string>${escapeXml(p.title ?? p.executable)}</string>
      <key>windowHandlingMethod</key>
      <integer>${p.windowHandlingMethod ?? 1}</integer>
    </dict>`).join('\n')}
  </array>`
    : '';

  // Standard SEB plist structure (compatible with SEB 3.x+ on Windows, Mac, and iOS)
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>originatorVersion</key>
  <string>SEB_Win_3.5.0</string>
  <key>startURL</key>
  <string>${escapeXml(opts.startURL)}</string>
  <key>sendBrowserExamKey</key>
  <true/>
  <key>browserExamKeyAllowedURLFilter</key>
  <string>${escapeXml(new URL(opts.startURL).origin + '/*')}</string>
  <key>allowQuit</key>
  ${bool(c.allowQuit, true)}
  <key>quitURLConfirm</key>
  ${bool(c.quitURLConfirm, true)}
  <key>hashedQuitPassword</key>
  ${str(c.hashedQuitPassword, '')}
  <key>showTaskBar</key>
  ${bool(c.showTaskBar, true)}
  <key>taskBarHeight</key>
  ${int(c.taskBarHeight, 40)}
  <key>allowedDisplays</key>
  ${int(c.allowedDisplays, 1)}
  <key>internalDisplayOnly</key>
  ${bool(c.internalDisplayOnly, true)}
  <key>enableBrowserWindowToolbar</key>
  <false/>
  <key>allowPreferencesWindow</key>
  <false/>
  <key>browserWindowAllowReload</key>
  ${bool(c.browserWindowAllowReload, true)}
  <key>newBrowserWindowAllowReload</key>
  <true/>
  <key>newBrowserWindowByLinkPolicy</key>
  <integer>2</integer>
  <key>openLinksInSameWindow</key>
  <false/>
  <key>enableJava</key>
  <false/>
  <key>enablePlugIns</key>
  <true/>
  <key>allowSpellCheck</key>
  ${bool(c.allowSpellCheck, false)}
  <key>allowDictionaryLookup</key>
  ${bool(c.allowDictionaryLookup, false)}
  <key>showTime</key>
  ${bool(c.showTime, true)}
  <key>showInputLanguage</key>
  ${bool(c.showInputLanguage, true)}
  <key>monitorProcesses</key>
  <true/>
  <key>allowSwitchToApplications</key>
  ${bool(permittedProcesses.length > 0 || c.allowSwitchToApplications, true)}
  <key>allowDownUploads</key>
  ${bool(c.allowDownUploads, !!opts.allowFileUpload)}
  <key>allowUploads</key>
  ${bool(c.allowUploads, !!opts.allowFileUpload)}
  <key>allowDownloads</key>
  ${bool(c.allowDownloads, false)}
  <key>chooseFileToUploadPolicy</key>
  ${int(c.chooseFileToUploadPolicy, 0)}
  <key>allowFlashFullscreen</key>
  <false/>
  <key>examSessionClearCookiesOnEnd</key>
  <true/>
  <key>URLFilterEnable</key>
  ${bool(c.URLFilterEnable, false)}
  <key>URLFilterEnableContentFilter</key>
  <false/>
  <key>cryptoIdentity</key>
  <string></string>
  <key>configFileEncryptionType</key>
  <integer>0</integer>${processesXml}
</dict>
</plist>`;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
