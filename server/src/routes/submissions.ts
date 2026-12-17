import { Router, Request, Response, NextFunction } from 'express';
import { pipeline } from 'stream/promises';
import { requireAuth, requireRole, requireExamAuth } from '../middleware/auth';
import { sebGuard } from '../middleware/sebGuard';
import { saveAnswersSchema, markSubmissionSchema } from '../utils/validators';
import { assertExamOwner } from '../services/examService';
import { getExamById } from '../services/examService';
import { getUserProfile } from '../services/authService';
import {
  getSubmissionById,
  getSubmissionFile,
  getLatestSubmissionFileRecord,
  saveAnswers,
  finalSubmit,
  getAllSubmissions,
  markSubmission,
  reopenForcedSubmission,
} from '../services/submissionService';
import { getDriveCredentialsFromUser, getPdfStreamFromDrive } from '../services/driveService';
import { downloadLimiter } from '../middleware/rateLimiter';

const router = Router();


// GET /api/submissions/my/:examId  — student (SEB required)
router.get(
  '/my/:examId',
  sebGuard,
  requireExamAuth,
  async (req: Request<{ examId: string }>, res: Response, next: NextFunction) => {
    try {
      const submissionId = req.examSession!.submissionId;
      const sub = await getSubmissionById(submissionId);
      res.json({ submission: sub });
    } catch (err) {
      next(err);
    }
  },
);

// PUT /api/submissions/my/:examId  — auto-save (SEB required)
router.put(
  '/my/:examId',
  sebGuard,
  requireExamAuth,
  async (req: Request<{ examId: string }>, res: Response, next: NextFunction) => {
    try {
      const submissionId = req.examSession!.submissionId;
      const { answers } = saveAnswersSchema.parse(req.body);
      const sebHash = (req as Request & { sebHash?: string }).sebHash ?? '';
      const sub = await saveAnswers(submissionId, answers, sebHash);
      res.json({ submission: sub, savedAt: new Date().toISOString() });
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/submissions/my/:examId/submit  — final submit (SEB required)
router.post(
  '/my/:examId/submit',
  sebGuard,
  requireExamAuth,
  async (req: Request<{ examId: string }>, res: Response, next: NextFunction) => {
    try {
      const submissionId = req.examSession!.submissionId;
      const { answers } = saveAnswersSchema.parse(req.body);
      const sebHash = (req as Request & { sebHash?: string }).sebHash ?? '';
      const sub = await finalSubmit(submissionId, answers, sebHash);
      const { notifyStudentSubmitted, notifyStudentLeft } = await import('../socket/handlers');
      notifyStudentSubmitted(
        sub.examId,
        sub.id,
        sub.studentName ?? 'Student',
        sub.studentRegNumber ?? '',
      );
      notifyStudentLeft(sub.examId, sub.id);
      res.json({ submission: sub });
    } catch (err) {
      next(err);
    }
  },
);

// GET /api/submissions/:examId  — teacher: list all submissions
router.get(
  '/:examId',
  requireAuth,
  requireRole('teacher', 'admin'),
  async (req: Request<{ examId: string }>, res: Response, next: NextFunction) => {
    try {
      await assertExamOwner(req.params.examId, req.user!.sub, req.user!.role);
      const subs = await getAllSubmissions(req.params.examId);
      res.json({ submissions: subs });
    } catch (err) {
      next(err);
    }
  },
);

// PATCH /api/submissions/mark/:submissionId  — teacher: assign marks
router.patch(
  '/mark/:submissionId',
  requireAuth,
  requireRole('teacher', 'admin'),
  async (req: Request<{ submissionId: string }>, res: Response, next: NextFunction) => {
    try {
      const { marksAwarded, teacherNote } = markSubmissionSchema.parse(req.body);
      const submission = await getSubmissionById(req.params.submissionId);
      if (!submission) {
        res.status(404).json({ error: 'Submission not found' });
        return;
      }
      await assertExamOwner(submission.examId, req.user!.sub, req.user!.role);
      const sub = await markSubmission(req.params.submissionId, marksAwarded, teacherNote);

      // Fire-and-forget: push grade to ERP for reconciliation
      // We need the exam to get erpCourseCode and totalMarks
      import('../services/examService').then(({ getExamById, getQuestions }) => {
        Promise.all([getExamById(sub.examId), getQuestions(sub.examId)]).then(([exam, questions]) => {
          if (!exam) return;
          const totalMarks = questions.reduce((sum, q) => sum + q.marks, 0);
          import('../services/erpService').then(({ pushGradeToERP }) => {
            pushGradeToERP({
              studentRegNumber: sub.studentRegNumber,
              erpCourseCode: exam.erpCourseCode,
              examId: exam.id,
              marksAwarded,
              totalMarks,
              examTitle: exam.title,
              assessmentType: exam.assessmentType ?? 'final_exam',
              weightPercentage: Number(exam.weightPercentage) || 60,
            }).catch((err: Error) => console.warn('[grading] ERP grade push failed:', err.message));
          });
        });
      });

      res.json({ submission: sub });
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/submissions/:submissionId/reopen — reopen an ungraded timer-forced attempt
router.post(
  '/:submissionId/reopen',
  requireAuth,
  requireRole('teacher', 'admin'),
  async (req: Request<{ submissionId: string }>, res: Response, next: NextFunction) => {
    try {
      const submission = await getSubmissionById(req.params.submissionId);
      if (!submission) {
        res.status(404).json({ error: 'Submission not found' });
        return;
      }

      await assertExamOwner(submission.examId, req.user!.sub, req.user!.role);
      const reopened = await reopenForcedSubmission(submission.id);
      res.json({ submission: reopened });
    } catch (err) {
      next(err);
    }
  },
);


// GET /api/submissions/file/:submissionId — teacher: download student-uploaded file
router.get(
  '/file/:submissionId/:attachmentId?',
  requireAuth,
  requireRole('teacher', 'admin'),
  downloadLimiter,
  async (
    req: Request<{ submissionId: string; attachmentId?: string }>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const submission = await getSubmissionById(req.params.submissionId);
      if (!submission) {
        res.status(404).json({ error: 'Submission not found' });
        return;
      }

      await assertExamOwner(submission.examId, req.user!.sub, req.user!.role);
      const file = req.params.attachmentId
        ? await getSubmissionFile(submission.id, req.params.attachmentId)
        : await getLatestSubmissionFileRecord(submission.id);
      const driveFileId = req.params.attachmentId
        ? file?.driveFileId
        : file?.driveFileId ?? submission.submissionFileId;
      const fileName = file?.fileName ?? submission.submissionFileName;
      const fileType = file?.fileType ?? submission.submissionFileType;
      const fileSize = file?.fileSize ?? submission.submissionFileSize;

      if (!driveFileId || !fileName) {
        res.status(404).json({ error: 'No uploaded file attached to this submission' });
        return;
      }
      if (req.params.attachmentId && !file) {
        res.status(404).json({ error: 'Uploaded file not found for this submission' });
        return;
      }

      const teacher = await getUserProfile(req.user!.sub);
      const creds = getDriveCredentialsFromUser(teacher);
      if (!teacher || !creds) {
        res.status(400).json({ error: 'Google Drive is not configured for downloads' });
        return;
      }

      console.info('[submission file download] request', {
        submissionId: req.params.submissionId,
        examId: submission.examId,
        teacherId: req.user!.sub,
      });

      const stream = await getPdfStreamFromDrive(driveFileId, creds);

      const rawName = fileName ?? 'submission';
      const safeName = String(rawName).replace(/[\r\n"]/g, '_').slice(0, 255);

      if (fileSize != null) {
        res.setHeader('Content-Length', String(fileSize));
      }
      res.setHeader('Content-Type', fileType ?? 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`);
      res.setHeader('Cache-Control', 'no-cache');

      stream.on('error', (err) => {
        console.error('[submission file download] stream error', {
          submissionId: req.params.submissionId,
          fileId: driveFileId,
          error: err?.message,
        });
      });

      req.on('close', () => {
        stream.destroy();
      });

      await pipeline(stream, res);
    } catch (err: any) {
      if (res.headersSent) {
        res.destroy(err);
        return;
      }

      if (err.status && typeof err.status === 'number') {
        res.status(err.status).json({ error: err.message || 'Download failed' });
      } else {
        next(err);
      }
    }
  },
);

export default router;
