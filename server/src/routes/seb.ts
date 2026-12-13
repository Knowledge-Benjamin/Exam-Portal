import path from 'path';
import multer from 'multer';
import { Router, Request, Response, NextFunction } from 'express';
import { sebGuard } from '../middleware/sebGuard';
import { apiLimiter, sebLimiter } from '../middleware/rateLimiter';
import { requireExamAuth } from '../middleware/auth';
import { getExamByToken, processSEBJoin } from '../services/sebService';
import { examJoinSchema, saveAnswersSchema } from '../utils/validators';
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
      res.json({ savedAt: sub.updatedAt });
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
        const { notifyStudentSubmitted } = await import('../socket/handlers');
        notifyStudentSubmitted(
          sub.examId,
          sub.id,
          sub.studentName ?? 'Student',
          sub.studentRegNumber ?? '',
        );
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
      res.json({ examTitle: exam.title });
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
      if ('examToken' in request) {
        const cookieOpts = getCookieOptions(req);
        res.cookie('exam_token', request.examToken, {
          ...cookieOpts,
          maxAge: 90 * 60 * 1000,
        });
        res.json(request);
        return;
      }
      res.status(202).json({ ok: true, ...request });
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
