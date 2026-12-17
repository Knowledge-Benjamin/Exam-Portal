import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { requireAuth, requireRole } from '../middleware/auth';
import { requireTrustedJsonOrigin } from '../middleware/csrfGuard';
import {
  createExamSchema,
  updateExamSchema,
} from '../utils/validators';
import {
  listExamsByTeacher,
  listAllExams,
  assertExamOwner,
  createExam,
  updateExam,
  publishExam,
  closeExam,
  republishExam,
  deleteExam,
  setPdfPath,
  getExamById,
  regenerateExamToken,
  archiveExam,
  unarchiveExam,
} from '../services/examService';
import { getRoomEvents, countRoomEvents } from '../services/roomEventService';
import { getExamStats } from '../services/examStatsService';
import {
  approveExamJoinRequest,
  listJoinRequestsForUser,
  listExamJoinRequests,
  rejectExamJoinRequest,
} from '../services/examJoinService';
import { getUserProfile } from '../services/authService';
import { uploadPdfToDrive, getPdfStreamFromDrive, DriveCredentials, getDriveCredentialsFromUser } from '../services/driveService';
import { env } from '../config/env';
import { neon } from '@neondatabase/serverless';
import { notifyJoinRequestChanged } from '../socket/handlers';

const router = Router();

// ─── Multer (PDF upload via Memory) ───────────────────────────────────────────

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.MAX_FILE_SIZE_MB * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const originalName = (file.originalname || '').toLowerCase();
    const isPdfExt = originalName.endsWith('.pdf');
    const isPdfMime =
      !file.mimetype ||
      file.mimetype === 'application/pdf' ||
      file.mimetype === 'application/x-pdf' ||
      file.mimetype === 'application/octet-stream' ||
      file.mimetype === 'binary/octet-stream' ||
      file.mimetype === 'application/acrobat' ||
      file.mimetype === 'application/vnd.pdf' ||
      file.mimetype === 'text/pdf';

    // Mobile file pickers often send application/octet-stream or empty mimetype
    if (isPdfExt || isPdfMime) {
      cb(null, true);
    } else {
      cb(new Error('Only PDF files (.pdf) are accepted as question papers.'));
    }
  },
});

// ─── Routes ──────────────────────────────────────────────────────────────────

router.get(
  '/join-requests',
  requireAuth,
  requireRole('teacher', 'admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const requests = await listJoinRequestsForUser(
        req.user!.sub,
        req.user!.role === 'admin',
      );
      res.json({ requests });
    } catch (err) {
      next(err);
    }
  },
);

router.get(
  '/:id/join-requests',
  requireAuth,
  requireRole('teacher', 'admin'),
  async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
      await assertExamOwner(req.params.id, req.user!.sub, req.user!.role);
      const requests = await listExamJoinRequests(req.params.id);
      res.json({ requests });
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  '/:id/join-requests/:requestId/approve',
  requireAuth,
  requireRole('teacher', 'admin'),
  requireTrustedJsonOrigin,
  async (
    req: Request<{ id: string; requestId: string }>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const exam = await assertExamOwner(req.params.id, req.user!.sub, req.user!.role);
      const result = await approveExamJoinRequest(
        req.params.id,
        req.params.requestId,
        req.user!.sub,
      );
      notifyJoinRequestChanged({
        examId: exam.id,
        teacherId: exam.teacherId,
        requestId: req.params.requestId,
        status: 'approved',
        examStartsAt: exam.startTime.toISOString(),
        examAccessOpensAt: new Date(
          exam.startTime.getTime() - exam.windowBufferMinutes * 60 * 1000,
        ).toISOString(),
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  '/:id/join-requests/:requestId/reject',
  requireAuth,
  requireRole('teacher', 'admin'),
  requireTrustedJsonOrigin,
  async (
    req: Request<{ id: string; requestId: string }>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const exam = await assertExamOwner(req.params.id, req.user!.sub, req.user!.role);
      await rejectExamJoinRequest(req.params.id, req.params.requestId, req.user!.sub);
      notifyJoinRequestChanged({
        examId: exam.id,
        teacherId: exam.teacherId,
        requestId: req.params.requestId,
        status: 'rejected',
      });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  },
);

// GET /api/exams  (supports ?archived=true)
router.get(
  '/',
  requireAuth,
  requireRole('teacher', 'admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const archived = req.query.archived === 'true';
      const examList = req.user!.role === 'admin'
        ? await listAllExams(archived)
        : await listExamsByTeacher(req.user!.sub, archived);
      res.json({ exams: examList });
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/exams
router.post(
  '/',
  requireAuth,
  requireRole('teacher', 'admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = createExamSchema.parse(req.body);
      const exam = await createExam(req.user!.sub, data);
      res.status(201).json({ exam });
    } catch (err) {
      next(err);
    }
  },
);

// GET /api/exams/erp-courses (Fetch courses from Multitech Web System / ERP)
router.get(
  '/erp-courses',
  requireAuth,
  requireRole('teacher', 'admin'),
  async (_req: Request, res: Response) => {
    // 1. Resolve ERP base URL: explicit ERP_BASE_URL > origin of ERP_WEBHOOK_URL > production default
    let rawUrl =
      env.ERP_BASE_URL ||
      (env.ERP_WEBHOOK_URL
        ? (() => {
            try {
              return new URL(env.ERP_WEBHOOK_URL).origin;
            } catch {
              return '';
            }
          })()
        : '') ||
      'https://multitech-bussiness-school-server.onrender.com';

    // Aggressively sanitize against common dashboard misconfigurations (e.g. pasting "KEY=VALUE")
    let erpBaseUrl = rawUrl
      .trim()
      .replace(/^[A-Z0-9_]+=\s*/i, '')
      .replace(/^["']|["']$/g, '')
      .replace(/\/+$/, '');

    if (erpBaseUrl && !/^https?:\/\//i.test(erpBaseUrl)) {
      erpBaseUrl = `https://${erpBaseUrl}`;
    }

    try {
      new URL(erpBaseUrl);
    } catch {
      erpBaseUrl = 'https://multitech-bussiness-school-server.onrender.com';
    }

    // Try HTTP fetch from ERP API
    let httpErrorMsg = '';
    try {
      const response = await fetch(`${erpBaseUrl}/api/course-units`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(15000), // 15s to allow for Render cold starts
      });

      if (response.ok) {
        const body = (await response.json()) as any;
        if (body.success && Array.isArray(body.data) && body.data.length > 0) {
          return res.json({ success: true, courses: body.data, source: 'live' });
        }
      } else {
        httpErrorMsg = `HTTP ${response.status}`;
        console.warn(`[erp-courses] ERP HTTP endpoint returned status ${response.status}`);
      }
    } catch (err: any) {
      httpErrorMsg = err.message || 'Connection failed';
      console.warn(`[erp-courses] ERP HTTP request to ${erpBaseUrl} failed:`, err.message);
    }

    // 2. Resilient fallback: Direct ERP Database Query via Neon if ERP_DATABASE_URL is provided
    if (env.ERP_DATABASE_URL) {
      try {
        const sql = neon(env.ERP_DATABASE_URL);
        const rows = (await sql`
          SELECT c.id, c.course_code, c.name, c.credits, c.target_year, c.target_semester,
                 p.id as programme_id, p.name as programme_name
          FROM courses c
          LEFT JOIN programmes p ON c.programme_id = p.id
          ORDER BY c.target_year ASC, c.target_semester ASC, c.course_code ASC
        `) as any[];

        const allCourses = Array.isArray(rows) ? [...rows] : [];

        // Also query programmes so every programme is guaranteed present
        try {
          const progRows = (await sql`
            SELECT id, name, slug
            FROM programmes
            WHERE active = true
            ORDER BY name ASC
          `) as any[];

          const existingProgIds = new Set(allCourses.map((r) => r.programme_id).filter(Boolean));
          const existingCodes = new Set(allCourses.map((r) => r.course_code));
          const stopWords = new Set(['of', 'in', 'and', 'the', 'for', 'to', 'a', 'an']);

          for (const p of progRows) {
            if (!existingProgIds.has(p.id)) {
              const words = String(p.name || '')
                .replace(/[^a-zA-Z0-9\s]/g, ' ')
                .split(/\s+/)
                .filter(Boolean);
              const acronym = words
                .filter((w) => !stopWords.has(w.toLowerCase()))
                .map((w) => w[0].toUpperCase())
                .join('') || `PRG${p.id}`;

              let candidateCode = `${acronym}101`;
              let counter = 101;
              while (existingCodes.has(candidateCode)) {
                candidateCode = `${acronym}${++counter}`;
              }
              existingCodes.add(candidateCode);

              allCourses.push({
                id: `p-${p.id}`,
                course_code: candidateCode,
                name: p.name,
                credits: 3,
                target_year: 1,
                target_semester: 1,
                programme_id: p.id,
                programme_name: p.name,
              });
            }
          }
        } catch (progErr: any) {
          console.warn('[erp-courses] Optional programme query error:', progErr.message);
        }

        if (allCourses.length > 0) {
          console.info(`[erp-courses] Loaded ${allCourses.length} courses directly from ERP database`);
          return res.json({ success: true, courses: allCourses, source: 'database' });
        }
      } catch (dbErr: any) {
        console.error('[erp-courses] ERP database query fallback also failed:', dbErr.message);
      }
    }

    // If both failed, return empty array with descriptive status
    return res.json({
      success: true,
      courses: [],
      source: 'error',
      message: `Could not reach ERP system (${httpErrorMsg || 'Endpoint unreachable'})`,
    });
  },
);

// GET /api/exams/:id
router.get(
  '/:id',
  requireAuth,
  requireRole('teacher', 'admin'),
  async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
      const exam = await assertExamOwner(req.params.id, req.user!.sub, req.user!.role);
      const baseUrl = env.CORS_ORIGIN;
      res.json({
        exam: {
          ...exam,
          sebGateUrl: exam.sebExamToken ? `${baseUrl}/seb/gate/${exam.sebExamToken}` : undefined,
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

// PATCH /api/exams/:id/archive
router.patch(
  '/:id/archive',
  requireAuth,
  requireRole('teacher', 'admin'),
  async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
      await archiveExam(req.params.id, req.user!.sub, req.user!.role);
      res.json({ success: true });
    } catch (err) {
      next(err);
    }
  },
);

// PATCH /api/exams/:id/unarchive
router.patch(
  '/:id/unarchive',
  requireAuth,
  requireRole('teacher', 'admin'),
  async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
      await unarchiveExam(req.params.id, req.user!.sub, req.user!.role);
      res.json({ success: true });
    } catch (err) {
      next(err);
    }
  },
);

// GET /api/exams/:id/room-logs?page=1&per=50
router.get(
  '/:id/room-logs',
  requireAuth,
  requireRole('teacher', 'admin'),
  async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
      const examId = req.params.id;
      // authorize: teacher must own exam; admin allowed
      if (req.user!.role !== 'admin') {
        await assertExamOwner(examId, req.user!.sub, req.user!.role);
      } else {
        const exam = await getExamById(examId);
        if (!exam) throw new Error('Exam not found');
      }

      const page = Math.max(1, parseInt(String(req.query.page || '1'), 10));
      const per = Math.min(200, Math.max(1, parseInt(String(req.query.per || '50'), 10)));
      const offset = (page - 1) * per;

      const [events, total] = await Promise.all([
        getRoomEvents(examId, per, offset),
        countRoomEvents(examId),
      ]);

      res.json({ events, paging: { page, per, total } });
    } catch (err) {
      next(err);
    }
  },
);

// GET /api/exams/:id/stats
router.get(
  '/:id/stats',
  requireAuth,
  requireRole('teacher', 'admin'),
  async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
      const examId = req.params.id;
      // authorize: teacher must own exam; admin allowed
      if (req.user!.role !== 'admin') {
        await assertExamOwner(examId, req.user!.sub, req.user!.role);
      } else {
        const exam = await getExamById(examId);
        if (!exam) throw new Error('Exam not found');
      }

      const stats = await getExamStats(examId);
      res.json(stats);
    } catch (err) {
      next(err);
    }
  },
);

// PATCH /api/exams/:id
router.patch(
  '/:id',
  requireAuth,
  requireRole('teacher', 'admin'),
  async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
      const data = updateExamSchema.parse(req.body);
      let exam = await updateExam(req.params.id, req.user!.sub, data, req.user!.role);
      let sebSynced = false;

      if (
        exam.status === 'active' &&
        (data.allowFileUpload !== undefined || data.sebSettings !== undefined)
      ) {
        try {
          await generateAndPushSEBFile(exam.id);
          exam = await assertExamOwner(exam.id, req.user!.sub, req.user!.role);
          sebSynced = true;
        } catch (syncErr: any) {
          console.warn('[patch exam] auto SEB sync warning:', syncErr?.message || syncErr);
        }
      }

      res.json({ exam, sebSynced });
    } catch (err) {
      next(err);
    }
  },
);

// DELETE /api/exams/:id
router.delete(
  '/:id',
  requireAuth,
  requireRole('teacher', 'admin'),
  async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
      await deleteExam(req.params.id, req.user!.sub, req.user!.role);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/exams/:id/publish
router.post(
  '/:id/publish',
  requireAuth,
  requireRole('teacher', 'admin'),
  async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
      const exam = await publishExam(req.params.id, req.user!.sub, req.user!.role);
      const baseUrl = env.CORS_ORIGIN;
      
      // Auto-generate SEB config file and push to Multitech ERP webhook
      let erpSyncSuccess = false;
      let erpSyncMessage = '';
      try {
        const { sebConfigKey } = await generateAndPushSEBFile(req.params.id);
        erpSyncSuccess = true;
        erpSyncMessage = 'Exam published and synchronized with Multitech Web System! Students can now download the Safe Exam Browser file directly from their student dashboard.';
      } catch (pushErr: any) {
        console.warn('[publish] auto generateAndPushSEBFile warning:', pushErr.message);
        erpSyncMessage = 'Exam is active, but ERP sync encountered an issue: ' + (pushErr.message || 'Check webhook config');
      }

      res.json({
        exam,
        sebGateUrl: `${baseUrl}/seb/gate/${exam.sebExamToken}`,
        erpSyncSuccess,
        message: erpSyncMessage,
      });
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/exams/:id/regenerate-token
router.post(
  '/:id/regenerate-token',
  requireAuth,
  requireRole('teacher', 'admin'),
  async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
      const exam = await regenerateExamToken(req.params.id, req.user!.sub, req.user!.role);
      const baseUrl = env.CORS_ORIGIN;
      res.json({
        exam,
        sebGateUrl: `${baseUrl}/seb/gate/${exam.sebExamToken}`,
      });
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/exams/:id/close
router.post(
  '/:id/close',
  requireAuth,
  requireRole('teacher', 'admin'),
  async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
      const exam = await closeExam(req.params.id, req.user!.sub, req.user!.role);
      const { cleanupExamRoomData } = await import('../socket/handlers');
      cleanupExamRoomData(req.params.id);
      res.json({ exam });
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/exams/:id/republish
router.post(
  '/:id/republish',
  requireAuth,
  requireRole('teacher', 'admin'),
  async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
      const exam = await republishExam(req.params.id, req.user!.sub, req.user!.role);
      res.json({ exam });
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/exams/:id/pdf
router.post(
  '/:id/pdf',
  requireAuth,
  requireRole('teacher', 'admin'),
  upload.single('pdf'),
  async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
      console.info('[pdf upload] request', {
        examId: req.params.id,
        teacherId: req.user?.sub,
        fileName: req.file?.originalname,
        fileSize: req.file?.size,
      });

      if (!req.file) {
        res.status(400).json({ error: 'No PDF file provided' });
        return;
      }

      // Verify file buffer starts with %PDF magic bytes or has .pdf extension
      const isPdfExt = (req.file.originalname || '').toLowerCase().endsWith('.pdf');
      const isPdfMagic = req.file.buffer.length >= 4 && req.file.buffer.subarray(0, 4).toString('ascii').startsWith('%PDF');
      if (!isPdfExt && !isPdfMagic) {
        res.status(400).json({ error: 'The uploaded file does not appear to be a valid PDF document.' });
        return;
      }

      const exam = await assertExamOwner(req.params.id, req.user!.sub, req.user!.role);
      
      const teacher = await getUserProfile(exam.teacherId);
      const creds = getDriveCredentialsFromUser(teacher);
      if (!teacher || !creds) {
        console.warn('[pdf upload] missing google drive configuration', { teacherId: exam.teacherId });
        res.status(400).json({ error: 'Google Drive is not configured for the exam owner. Please connect Google Drive in Settings before uploading question papers.' });
        return;
      }

      const mimeType = 'application/pdf';
      const fileId = await uploadPdfToDrive(req.file.buffer, req.file.originalname, mimeType, creds);
      await setPdfPath(req.params.id, req.user!.sub, fileId, req.user!.role);

      console.info('[pdf upload] success', { examId: req.params.id, teacherId: req.user!.sub, fileId });
      res.json({ filename: fileId });
    } catch (err: any) {
      console.error('[pdf upload] error', err);
      res.status(400).json({ error: err?.message || 'Failed to upload PDF question paper' });
    }
  },
);

// GET /api/exams/:id/pdf/download, /:id/pdf-blob, /:id/pdf
const handlePdfDownload = async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
  try {
    const examId = req.params.id;
    const rawCookies = String(req.headers.cookie ?? '');
    const accessToken = req.cookies?.access_token as string | undefined;

    console.info('[pdf download] request', {
      examId,
      origin: req.get('origin'),
      host: req.get('host'),
      cookieHeaderPresent: rawCookies.length > 0,
      hasAccessToken: !!accessToken,
      hasExamToken: !!req.cookies?.exam_token,
      path: req.originalUrl,
    });

    let isAuthorized = false;
    let teacherIdFromToken: string | null = null;

    // 1. Check teacher auth
    if (accessToken) {
      const { verifyAccessToken } = await import('../utils/token');
      try {
        const user = verifyAccessToken(accessToken);
        if (user.role === 'admin' || user.role === 'teacher') {
          isAuthorized = true;
          teacherIdFromToken = user.sub;
          console.info('[pdf download] authorized via teacher access token', { examId, teacherIdFromToken });
        }
      } catch (err) {
        console.warn('[pdf download] access token invalid or expired', { examId, message: err instanceof Error ? err.message : String(err) });
      }
    }

    // 2. Check student exam session via cookie, Bearer header, or x-exam-token
    if (!isAuthorized) {
      const authHeader = req.headers.authorization;
      const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
      const headerToken = (req.headers['x-exam-token'] as string | undefined)?.trim();
      const examToken = (req.cookies?.exam_token as string | undefined) || bearerToken || headerToken;

      if (examToken) {
        const { verifyExamToken } = await import('../utils/token');
        try {
          const session = verifyExamToken(examToken);
          if (session.examId === examId) {
            isAuthorized = true;
            console.info('[pdf download] authorized via exam token', { examId });
          } else {
            console.warn('[pdf download] exam token mismatch', { examId, tokenExamId: session.examId });
          }
        } catch (err) {
          console.warn('[pdf download] exam token verification failed', { examId, message: err instanceof Error ? err.message : String(err) });
        }
      } else {
        console.warn('[pdf download] no exam_token found in cookies or headers', {
          cookieHeaderPresent: rawCookies.length > 0,
          examId,
          hasAccessToken: !!accessToken,
        });
      }
    }

    if (!isAuthorized) {
      console.warn('[pdf download] unauthorized pdf access attempt', {
        examId,
        hasAccessToken: !!accessToken,
        hasExamToken: !!req.cookies?.exam_token,
      });
      res.status(401).json({ error: 'Not authorized to view this PDF' });
      return;
    }

    const exam = await getExamById(examId);
    if (!exam || !exam.pdfPath) {
      console.warn('[pdf download] exam or pdf not found', { examId, hasExam: !!exam, pdfPath: exam?.pdfPath });
      res.status(404).json({ error: 'Exam or PDF not found' });
      return;
    }

    if (teacherIdFromToken && exam.teacherId !== teacherIdFromToken && req.user?.role !== 'admin') {
      console.warn('[pdf download] teacher token mismatch', { examId, ownerId: exam.teacherId, tokenOwnerId: teacherIdFromToken });
      res.status(403).json({ error: 'You do not own this exam' });
      return;
    }

    const teacher = await getUserProfile(exam.teacherId);
    const creds = getDriveCredentialsFromUser(teacher);
    if (!teacher || !creds) {
      console.error('[pdf download] missing drive credentials for exam owner', { examId, teacherId: exam.teacherId });
      res.status(500).json({ error: 'Google Drive is not configured for this exam owner.' });
      return;
    }

    console.info('[pdf download] streaming pdf from drive', { examId, fileId: exam.pdfPath, teacherId: exam.teacherId });
    const stream = await getPdfStreamFromDrive(exam.pdfPath, creds);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="exam.pdf"');
    stream.pipe(res);
  } catch (err) {
    console.error('[pdf download] error', err);
    next(err);
  }
};

router.get('/:id/pdf/download', handlePdfDownload);
router.get('/:id/pdf-blob', handlePdfDownload);
router.get('/:id/pdf', handlePdfDownload);

import { generateAndPushSEBFile } from '../services/erpService';

// POST /api/exams/:id/generate-seb
// Generates a server-side .seb config file, stores the sebConfigKey,
// and pushes the exam record + base64 file to the ERP.
router.post(
  '/:id/generate-seb',
  requireAuth,
  requireRole('teacher', 'admin'),
  async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
      const exam = await assertExamOwner(req.params.id, req.user!.sub, req.user!.role);

      if (exam.status !== 'active') {
        res.status(400).json({ error: 'Exam must be published (active) before generating a SEB file.' });
        return;
      }

      const { sebConfigKey, sebFileBase64 } = await generateAndPushSEBFile(req.params.id);

      res.json({
        ok: true,
        sebConfigKey,
        sebFileBase64,
        filename: `${exam.title.replace(/[^a-z0-9]/gi, '_')}_exam.seb`,
        message: 'SEB file generated and pushed to ERP. Students can now download it from their dashboard.',
      });
    } catch (err) {
      next(err);
    }
  },
);

export default router;
