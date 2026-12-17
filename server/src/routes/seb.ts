import { randomUUID } from 'crypto';
import path from 'path';
import multer from 'multer';
import { Router, Request, Response, NextFunction } from 'express';
import { sebGuard } from '../middleware/sebGuard';
import { apiLimiter, sebLimiter } from '../middleware/rateLimiter';
import { requireExamAuth } from '../middleware/auth';
import { getExamByToken, processSEBJoin } from '../services/sebService';
import { examJoinSchema, nativeAgentEventSchema, saveAnswersSchema } from '../utils/validators';
import { createExamJoinRequest, getExamJoinRequestStatus } from '../services/examJoinService';
import { assertExamAcceptingSubmissions, getExamById, getQuestions } from '../services/examService';
import {
  getSubmissionById,
  getSubmissionFiles,
  getSubmissionWithFiles,
  reserveSubmissionFileSlot,
  releaseSubmissionFileSlot,
  saveAnswers,
  finalSubmit,
  saveSubmissionFile,
  saveForensicEvents,
} from '../services/submissionService';
import { getUserProfile } from '../services/authService';
import {
  deletePdfFromDrive,
  getDriveCredentialsFromUser,
  uploadPdfToDrive,
  getPdfStreamFromDrive,
} from '../services/driveService';
import {
  containsExecutableZipEntry,
  isExecutableContent,
  isFileExtensionAllowed,
  isFileTypeAllowed,
  MAX_SUBMISSION_FILE_SIZE_MB,
  MAX_SUBMISSION_FILES,
} from '../utils/fileTypes';
import { env } from '../config/env';
import { getCookieOptions } from '../utils/cookieOptions';
import {
  createNativeAgentPairing,
  consumeNativeAgentPairing,
  type NativeAgentPairing,
} from '../services/nativeAgentService';
import { notifyJoinRequestChanged } from '../socket/handlers';
import {
  signNativeAgentToken,
  verifyNativeAgentToken,
  type NativeAgentTokenPayload,
} from '../utils/token';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_SUBMISSION_FILE_SIZE_MB * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!isFileExtensionAllowed(file.originalname)) {
      cb(new Error(`File extension not allowed: ${file.originalname}`));
      return;
    }

    if (!isFileTypeAllowed(file.mimetype)) {
      cb(new Error('This file type is not allowed for security reasons'));
      return;
    }

    if (!isFileExtensionAllowed(file.originalname)) {
      cb(new Error(`File extension not allowed: ${file.originalname}`));
      return;
    }

    cb(null, true);
  },
});

const router = Router();

router.post(
  '/forensics/agent-ticket',
  requireExamAuth,
  sebGuard,
  sebLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { examId, submissionId } = req.examSession!;
      const [exam, submission] = await Promise.all([
        getExamById(examId),
        getSubmissionById(submissionId),
      ]);
      if (!exam || !submission || submission.examId !== examId) {
        res.status(404).json({ error: 'Exam session was not found.' });
        return;
      }
      if (submission.isFinal) {
        res.status(409).json({ error: 'Monitoring cannot be paired after submission.' });
        return;
      }

      const permittedProcesses = (exam.sebSettings?.permittedProcesses ?? [])
        .filter((process) => process.os === undefined || process.os === 1)
        .map((process) => ({
          executable: process.executable,
          path: process.path || undefined,
          title: process.title || process.executable,
        }));
      if (permittedProcesses.length === 0) {
        res.status(409).json({ error: 'This exam has no permitted Windows applications to monitor.' });
        return;
      }

      const apiBaseUrl = `${req.protocol}://${req.get('host')}`;
      const pairing = await createNativeAgentPairing(submissionId, examId, permittedProcesses, apiBaseUrl);
      res.json({
        ...pairing,
        apiBaseUrl,
        permittedProcesses: permittedProcesses.map(({ executable, title }) => ({ executable, title })),
        fileObservationScope: ['Documents', 'Desktop', 'Downloads'],
        attribution: 'unattributed',
      });
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  '/forensics/agent-pair',
  sebLimiter,
  async (req: Request, res: Response) => {
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    if (!/^\d{8}$/.test(code)) {
      res.status(400).json({ error: 'Enter the 8-digit pairing code shown in the exam room.' });
      return;
    }

    let pairing: NativeAgentPairing | null;
    try {
      pairing = await consumeNativeAgentPairing(code);
    } catch (err) {
      console.error('[native monitoring] pairing-code exchange failed:', err);
      res.status(500).json({ error: 'Could not verify the pairing code. Please try again.' });
      return;
    }
    if (!pairing) {
      res.status(401).json({ error: 'Pairing code is invalid or expired. Generate a new code in the exam room.' });
      return;
    }

    const permittedExecutables = pairing.permittedProcesses.map((process) =>
      process.executable.toLowerCase().replace(/\.exe$/i, ''),
    );
    res.json({
      token: signNativeAgentToken({
        examId: pairing.examId,
        submissionId: pairing.submissionId,
        permittedExecutables,
      }),
      apiBaseUrl: pairing.apiBaseUrl,
      permittedProcesses: pairing.permittedProcesses,
    });
  },
);

router.post(
  '/forensics/native-event',
  apiLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const authorization = req.get('authorization') ?? '';
      const token = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
      if (!token) {
        res.status(401).json({ error: 'Native monitoring authorization is required.' });
        return;
      }

      let agent: NativeAgentTokenPayload;
      try {
        agent = verifyNativeAgentToken(token);
      } catch {
        res.status(401).json({ error: 'Native monitoring session is invalid or expired.' });
        return;
      }

      const parsed = nativeAgentEventSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Native monitoring event failed validation.' });
        return;
      }
      const event = parsed.data;
      const metadata = event.metadata ?? {};
      if (
        event.type === 'permitted_app_opened'
        || event.type === 'permitted_app_closed'
        || event.type === 'permitted_app_observed'
      ) {
        const executable = typeof metadata.executable === 'string'
          ? metadata.executable.toLowerCase().replace(/\.exe$/i, '')
          : '';
        if (!executable || !agent.permittedExecutables.includes(executable)) {
          res.status(403).json({ error: 'Event does not match an application permitted for this exam.' });
          return;
        }
      }
      if (event.type === 'file_change_observed' && metadata.attribution !== 'unattributed') {
        res.status(400).json({ error: 'File changes must be recorded as unattributed observations.' });
        return;
      }
      if (event.type === 'file_change_observed') {
        const validDirectories = ['Documents', 'Desktop', 'Downloads'];
        const validActions = ['created', 'changed', 'renamed'];
        if (
          typeof metadata.fileName !== 'string'
          || metadata.fileName.length > 255
          || !validDirectories.includes(String(metadata.directory))
          || !validActions.includes(String(metadata.changeAction))
        ) {
          res.status(400).json({ error: 'File-change observation is invalid.' });
          return;
        }
        if (Array.isArray(metadata.permittedAppsRunning)) {
          const runningApps = metadata.permittedAppsRunning;
          if (runningApps.length > 30 || runningApps.some((name) =>
            typeof name !== 'string'
            || !agent.permittedExecutables.includes(name.toLowerCase().replace(/\.exe$/i, '')),
          )) {
            res.status(400).json({ error: 'File-change app correlation contains an unpermitted process.' });
            return;
          }
        }
      }

      const submission = await getSubmissionById(agent.submissionId);
      if (!submission || submission.examId !== agent.examId || submission.isFinal) {
        res.status(409).json({ error: 'Exam session is no longer accepting monitoring events.' });
        return;
      }

      await saveForensicEvents(agent.submissionId, [{
        ...event,
        timestamp: new Date().toISOString(),
        metadata: { ...metadata, agentObservedAt: event.timestamp, source: 'windows-user-mode-agent' },
      }]);
      res.json({ ok: true, eventId: event.id });
    } catch (err) {
      next(err);
    }
  },
);

/**
 * GET /seb/gate/:token
 *
 * Embedded in the .seb config file. Redirects SEB browser to the React lobby.
 */
router.get(
  '/gate/:token',
  sebLimiter,
  (req: Request<{ token: string }>, res: Response) => {
    res.redirect(`${env.CORS_ORIGIN}/exam-join/${req.params.token}`);
  },
);

/**
 * GET /seb/exam/:examId
 *
 * Student-facing exam data endpoint — requires only the exam_token cookie.
 * Returns exam metadata so ExamRoom can render without a teacher access_token.
 */
router.get(
  '/exam/:examId',
  requireExamAuth,
  sebGuard,
  async (req: Request<{ examId: string }>, res: Response, next: NextFunction) => {
    try {
      // Verify the exam_token matches the requested examId
      if (req.examSession!.examId !== req.params.examId) {
        res.status(403).json({ error: 'Token does not match this exam' });
        return;
      }
      const exam = await getExamById(req.params.examId);
      if (!exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      // Sanitize exam object for student: remove sebConfigKey (sensitive)
      const { sebConfigKey, ...sanitizedExam } = exam;
      res.json({ exam: sanitizedExam });
    } catch (err) {
      next(err);
    }
  },
);

/**
 * GET /seb/exam/:examId/questions
 *
 * Student-facing questions endpoint — requires only the exam_token.
 */
router.get(
  '/exam/:examId/questions',
  requireExamAuth,
  sebGuard,
  async (req: Request<{ examId: string }>, res: Response, next: NextFunction) => {
    try {
      if (req.examSession!.examId !== req.params.examId) {
        res.status(403).json({ error: 'Token does not match this exam' });
        return;
      }
      const questions = await getQuestions(req.params.examId);
      res.json({ questions });
    } catch (err) {
      next(err);
    }
  },
);

/**
 * GET /seb/exam/:examId/pdf-blob
 * GET /seb/exam/:examId/pdf
 *
 * Student-facing PDF streaming endpoint — requires only the exam_token.
 */
router.get(
  '/exam/:examId/pdf-blob',
  requireExamAuth,
  sebGuard,
  async (req: Request<{ examId: string }>, res: Response, next: NextFunction) => {
    try {
      if (req.examSession!.examId !== req.params.examId) {
        res.status(403).json({ error: 'Token does not match this exam' });
        return;
      }
      const exam = await getExamById(req.params.examId);
      if (!exam || !exam.pdfPath) {
        res.status(404).json({ error: 'Exam or PDF not found' });
        return;
      }
      const teacher = await getUserProfile(exam.teacherId);
      const creds = getDriveCredentialsFromUser(teacher);
      if (!teacher || !creds) {
        res.status(500).json({ error: 'Google Drive is not configured for this exam owner.' });
        return;
      }
      const stream = await getPdfStreamFromDrive(exam.pdfPath, creds);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'inline; filename="exam.pdf"');
      stream.pipe(res);
    } catch (err) {
      next(err);
    }
  },
);

router.get(
  '/exam/:examId/pdf',
  requireExamAuth,
  sebGuard,
  async (req: Request<{ examId: string }>, res: Response, next: NextFunction) => {
    try {
      if (req.examSession!.examId !== req.params.examId) {
        res.status(403).json({ error: 'Token does not match this exam' });
        return;
      }
      const exam = await getExamById(req.params.examId);
      if (!exam || !exam.pdfPath) {
        res.status(404).json({ error: 'Exam or PDF not found' });
        return;
      }
      const teacher = await getUserProfile(exam.teacherId);
      const creds = getDriveCredentialsFromUser(teacher);
      if (!teacher || !creds) {
        res.status(500).json({ error: 'Google Drive is not configured for this exam owner.' });
        return;
      }
      const stream = await getPdfStreamFromDrive(exam.pdfPath, creds);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'inline; filename="exam.pdf"');
      stream.pipe(res);
    } catch (err) {
      next(err);
    }
  },
);

/**
 * GET /seb/submission or /seb/submission/:id
 *
 * Student-facing submission endpoint — returns their own submission using exam_token.
 * Supports both /submission and /submission/:id paths for complete frontend compatibility.
 */
router.get(
  ['/submission', '/submission/:id'],
  requireExamAuth,
  sebGuard,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const sub = await getSubmissionWithFiles(req.examSession!.submissionId);
      res.json({ submission: sub });
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  '/submission/upload',
  requireExamAuth,
  sebGuard,
  upload.single('file'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      console.info('[seb submission file upload] request', {
        examId: req.examSession?.examId,
        submissionId: req.examSession?.submissionId,
        fileName: req.file?.originalname,
        fileSize: req.file?.size,
        fileType: req.file?.mimetype,
      });

      if (!req.file) {
        res.status(400).json({ error: 'No file uploaded' });
        return;
      }

      const exam = await assertExamAcceptingSubmissions(req.examSession!.examId);
      if (!exam.allowFileUpload) {
        res.status(403).json({ error: 'File uploads are not enabled for this exam' });
        return;
      }

      const submissionId = req.examSession!.submissionId;
      const submission = await getSubmissionById(submissionId);
      if (!submission) {
        res.status(404).json({ error: 'Submission not found' });
        return;
      }

      if (submission.examId !== req.examSession!.examId) {
        res.status(400).json({ error: 'Submission does not belong to this exam' });
        return;
      }

      if (submission.isFinal) {
        res.status(400).json({ error: 'Cannot upload files after final submission' });
        return;
      }

      const teacher = await getUserProfile(exam.teacherId);
      const creds = getDriveCredentialsFromUser(teacher);

      if (!teacher || !creds) {
        console.warn('[seb submission file upload] missing google drive configuration', { teacherId: exam.teacherId });
        res.status(400).json({ error: 'Google Drive is not configured for submissions' });
        return;
      }

      if (!isFileExtensionAllowed(req.file.originalname)) {
        res.status(400).json({ error: `File extension not allowed: ${req.file.originalname}` });
        return;
      }

      if (isExecutableContent(req.file.buffer)) {
        res.status(400).json({ error: 'Executable files cannot be submitted.' });
        return;
      }
      if (
        path.extname(req.file.originalname).toLowerCase() === '.zip'
        && containsExecutableZipEntry(req.file.buffer)
      ) {
        res.status(400).json({
          error: 'This ZIP is invalid, uses an unsupported format, or contains an executable or script file that cannot be submitted.',
        });
        return;
      }

      await reserveSubmissionFileSlot(submissionId);
      let fileId: string | null = null;
      let attachment;
      try {
        fileId = await uploadPdfToDrive(req.file.buffer, req.file.originalname, req.file.mimetype, creds);
        attachment = await saveSubmissionFile(
          submissionId,
          fileId,
          req.file.originalname,
          req.file.mimetype,
          req.file.size,
        );
      } catch (err) {
        if (fileId) await deletePdfFromDrive(fileId, creds);
        await releaseSubmissionFileSlot(submissionId);
        throw err;
      }

      console.info('[seb submission file upload] success', {
        examId: req.examSession!.examId,
        submissionId,
        fileId,
        fileName: req.file.originalname,
      });

      await saveForensicEvents(submissionId, [{
        id: randomUUID(),
        timestamp: new Date().toISOString(),
        type: 'file_attach',
        title: 'Submission file uploaded',
        description: `${attachment.fileName} (${attachment.fileSize} bytes)`,
        severity: 'info',
        metadata: {
          fileName: attachment.fileName,
          fileType: attachment.fileType,
          fileSize: attachment.fileSize,
        },
      }]);

      res.json({
        submission: await getSubmissionWithFiles(submissionId),
        attachment,
        fileId,
        fileName: attachment.fileName,
        maxFiles: MAX_SUBMISSION_FILES,
      });
    } catch (err: any) {
      console.error('[seb submission file upload] error', err);
      if (err.message?.includes('not allowed')) {
        res.status(400).json({ error: err.message });
      } else {
        next(err);
      }
    }
  },
);

/**
 * PUT /seb/submission/save
 *
 * Auto-save answers via REST (fallback if socket not connected).
 */
router.put(
  '/submission/save',
  requireExamAuth,
  sebGuard,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { answers, forensics } = saveAnswersSchema.parse(req.body);
      const sub = await saveAnswers(req.examSession!.submissionId, answers, 'rest-save', forensics);
      res.json({
        savedAt: sub.updatedAt,
        forensicEventIds: (forensics ?? []).map((event) => event.id),
      });
    } catch (err) {
      next(err);
    }
  },
);

/**
 * POST /seb/submission/submit
 *
 * Final submit for the student.
 */
router.post(
  '/submission/submit',
  requireExamAuth,
  sebGuard,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { answers, forensics } = saveAnswersSchema.parse(req.body);
      const sub = await finalSubmit(req.examSession!.submissionId, answers, 'rest-submit', false, forensics);

      // Notify live teacher room monitor
      try {
        const { notifyStudentSubmitted, notifyStudentLeft } = await import('../socket/handlers');
        notifyStudentSubmitted(
          sub.examId,
          sub.id,
          sub.studentName ?? 'Student',
          sub.studentRegNumber ?? '',
        );
        notifyStudentLeft(sub.examId, sub.id);
      } catch (notifyErr) {
        console.warn('[seb submit] failed to notify monitor:', notifyErr);
      }

      res.json({ submission: sub });
    } catch (err) {
      next(err);
    }
  },
);

import { verifyStudentPin } from '../services/erpService';

router.get(
  '/join/:token/info',
  sebLimiter,
  async (req: Request<{ token: string }>, res: Response, next: NextFunction) => {
    try {
      const exam = await getExamByToken(req.params.token);
      if (!exam) {
        res.status(404).json({ error: 'Exam not found or link is invalid' });
        return;
      }
      const accessOpensAt = exam.status === 'active'
        ? new Date(exam.startTime.getTime() - exam.windowBufferMinutes * 60 * 1000).toISOString()
        : null;
      const examStartsAt = exam.status === 'active' ? exam.startTime.toISOString() : null;
      res.json({ examTitle: exam.title, accessOpensAt, examStartsAt, serverTime: new Date().toISOString() });
    } catch (err) {
      next(err);
    }
  },
);

router.get(
  '/join/:token/approval-mode',
  sebLimiter,
  sebGuard,
  async (req: Request<{ token: string }>, res: Response, next: NextFunction) => {
    try {
      const exam = await getExamByToken(req.params.token);
      if (!exam) {
        res.status(404).json({ error: 'Exam not found or link is invalid' });
        return;
      }
      res.json({ approvalRequired: true });
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  '/join/:token',
  sebLimiter,
  sebGuard,
  async (req: Request<{ token: string }>, res: Response, next: NextFunction) => {
    try {
      const { studentName, studentRegNumber } = examJoinSchema.parse(req.body);
      const exam = await getExamByToken(req.params.token);
      if (!exam) {
        res.status(404).json({ error: 'Exam not found or link is invalid' });
        return;
      }

      const request = await createExamJoinRequest(
        exam.id,
        studentName,
        studentRegNumber,
        req.ip ?? '',
      );
      const { teacherId, ...requestResponse } = request;
      if (!('examToken' in requestResponse)) {
        notifyJoinRequestChanged({
          examId: exam.id,
          teacherId,
          requestId: request.requestId,
        });
      }
      if ('examToken' in requestResponse) {
        const cookieOpts = getCookieOptions(req);
        res.cookie('exam_token', requestResponse.examToken, {
          ...cookieOpts,
          maxAge: 90 * 60 * 1000,
        });
        res.json(requestResponse);
        return;
      }
      res.status(202).json({ ok: true, ...requestResponse });
    } catch (err) {
      next(err);
    }
  },
);

router.get(
  '/join/:token/requests/:requestId',
  apiLimiter,
  sebGuard,
  async (
    req: Request<{ token: string; requestId: string }>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const requestToken = req.get('x-join-request-token');
      if (!requestToken) {
        res.status(401).json({ error: 'Join request credential is required' });
        return;
      }
      const studentName = req.get('x-join-student-name');
      const studentRegNumber = req.get('x-join-student-reg-number');
      if (!studentName || !studentRegNumber) {
        res.status(400).json({ error: 'Candidate name and registration number are required to resume a request.' });
        return;
      }
      const exam = await getExamByToken(req.params.token);
      if (!exam) {
        res.status(404).json({ error: 'Exam not found or link is invalid' });
        return;
      }
      const result = await getExamJoinRequestStatus(
        exam.id,
        req.params.requestId,
        requestToken,
        studentName,
        studentRegNumber,
      );
      if ('examToken' in result) {
        const cookieOpts = getCookieOptions(req);
        res.cookie('exam_token', result.examToken, {
          ...cookieOpts,
          maxAge: 90 * 60 * 1000,
        });
      }
      res.json(result);
    } catch (err) {
      next(err);
    }
  },
);

/**
 * POST /seb/join-with-pin/:token
 *
 * PIN-based join flow. The student enters a 6-digit PIN they generated from
 * the ERP student dashboard. This endpoint verifies the PIN with the ERP,
 * retrieves the canonical student identity (name + reg number), then completes
 * the standard SEB join — no manual name entry needed, no impersonation risk.
 */
router.post(
  '/join-with-pin/:token',
  sebLimiter,
  sebGuard,
  async (req: Request<{ token: string }>, res: Response, next: NextFunction) => {
    try {
      const { pin } = req.body as { pin?: string };
      if (!pin || !/^\d{6}$/.test(pin)) {
        res.status(400).json({ error: 'A valid 6-digit Exam PIN is required.' });
        return;
      }

      // Verify PIN with ERP — single-use, 1-hour TTL
      const identity = await verifyStudentPin(pin);

      const ipAddress = req.ip ?? '';
      const result = await processSEBJoin(
        req.params.token,
        identity.studentName,
        identity.studentRegNumber,
        ipAddress,
      );

      const cookieOpts = getCookieOptions(req);
      res.cookie('exam_token', result.examToken, {
        ...cookieOpts,
        maxAge: 90 * 60 * 1000,
      });

      res.json({
        ok: true,
        examId: result.examId,
        examToken: result.examToken,
        studentName: identity.studentName,
        studentRegNumber: identity.studentRegNumber,
      });
    } catch (err) {
      next(err);
    }
  },
);

export default router;
