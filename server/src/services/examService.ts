import { eq, and, asc, isNull, isNotNull, ne } from 'drizzle-orm';
import { db } from '../db/db';
import { exams, questions, submissions, examRoomEvents } from '../db/schema';
import { AppError } from '../middleware/errorHandler';
import { randomHex } from '../utils/crypto';

// ─── Exams ───────────────────────────────────────────────────────────────────

export async function listExamsByTeacher(teacherId: string, archived = false) {
  return db
    .select()
    .from(exams)
    .where(and(
      eq(exams.teacherId, teacherId),
      archived ? isNotNull(exams.archivedAt) : isNull(exams.archivedAt),
    ))
    .orderBy(asc(exams.createdAt));
}

export async function listAllExams(archived = false) {
  return db
    .select()
    .from(exams)
    .where(archived ? isNotNull(exams.archivedAt) : isNull(exams.archivedAt))
    .orderBy(asc(exams.createdAt));
}

export async function archiveExam(examId: string, userId: string, role?: string) {
  const exam = await assertExamOwner(examId, userId, role);
  if (exam.status === 'active') throw new AppError(400, 'Cannot archive an active exam — close it first');
  await db.update(exams).set({ archivedAt: new Date(), updatedAt: new Date() }).where(eq(exams.id, examId));
}

export async function unarchiveExam(examId: string, userId: string, role?: string) {
  await assertExamOwner(examId, userId, role);
  await db.update(exams).set({ archivedAt: null, updatedAt: new Date() }).where(eq(exams.id, examId));
}

import { examScheduler } from './examScheduler';

export async function getExamById(examId: string) {
  const [exam] = await db.select().from(exams).where(eq(exams.id, examId));
  if (!exam) return null;

  // JIT Evaluation: if active but past deadline, self-close immediately
  if (exam.status === 'active') {
    const bufferMs = exam.windowBufferMinutes * 60 * 1000;
    const deadline = new Date(exam.endTime.getTime() + bufferMs);
    if (Date.now() > deadline.getTime()) {
      await db.update(exams).set({ status: 'closed', updatedAt: new Date() }).where(eq(exams.id, examId));
      examScheduler.cancel(examId);
      exam.status = 'closed';
    }
  }

  return exam;
}

const FORCE_SUBMIT_GRACE_MS = 2500;

export async function assertExamAcceptingSubmissions(examId: string, allowForceSubmitGrace = false) {
  const exam = await getExamById(examId);
  if (!exam) throw new AppError(404, 'Exam not found');

  const now = Date.now();
  const bufferMs = exam.windowBufferMinutes * 60 * 1000;
  const opensAt = exam.startTime.getTime() - bufferMs;
  const closesAt = exam.endTime.getTime() + bufferMs;
  const isOpen = exam.status === 'active' && now >= opensAt && now <= closesAt;
  const isForceSubmitGrace = allowForceSubmitGrace
    && exam.status === 'closed'
    && now > closesAt
    && now <= closesAt + FORCE_SUBMIT_GRACE_MS;
  if (!isOpen && !isForceSubmitGrace) {
    throw new AppError(403, 'The exam submission window is closed');
  }

  return exam;
}

export async function assertExamOwner(examId: string, userId: string, role?: string) {
  const exam = await getExamById(examId);
  if (!exam) throw new AppError(404, 'Exam not found');
  if (role === 'admin') return exam;
  if (exam.teacherId !== userId) throw new AppError(403, 'Access denied');
  return exam;
}

import type { SebSettings } from '../db/schema';

export async function createExam(
  teacherId: string,
  data: {
    title: string;
    erpCourseCode: string;
    description?: string;
    questionSource: 'pdf' | 'builder';
    startTime: string;
    durationMinutes: number;
    windowBufferMinutes: number;
    sebConfigKey?: string;
    allowFileUpload?: boolean;
    assessmentType?: 'final_exam' | 'coursework';
    weightPercentage?: number;
    sebSettings?: SebSettings;
  },
) {
  const start = new Date(data.startTime);
  const end = new Date(start.getTime() + data.durationMinutes * 60 * 1000);

  const [exam] = await db
    .insert(exams)
    .values({
      title: data.title,
      erpCourseCode: data.erpCourseCode,
      description: data.description,
      teacherId,
      questionSource: data.questionSource,
      startTime: start,
      endTime: end,
      durationMinutes: data.durationMinutes,
      windowBufferMinutes: data.windowBufferMinutes,
      allowFileUpload: data.allowFileUpload ?? false,
      assessmentType: data.assessmentType ?? 'final_exam',
      weightPercentage: String(data.weightPercentage ?? 60),
      sebConfigKey: data.sebConfigKey,
      sebSettings: data.sebSettings ?? {},
      status: 'draft',
    })
    .returning();

  return exam;
}

export async function updateExam(
  examId: string,
  userId: string,
  data: Partial<{
    title: string;
    description: string;
    startTime: string;
    durationMinutes: number;
    windowBufferMinutes: number;
    sebConfigKey: string;
    allowFileUpload: boolean;
    assessmentType: 'final_exam' | 'coursework';
    weightPercentage: number;
    sebSettings: SebSettings;
  }>,
  role?: string,
) {
  const isScheduleEdit = data.startTime !== undefined
    || data.durationMinutes !== undefined
    || data.windowBufferMinutes !== undefined;
  let exam: NonNullable<Awaited<ReturnType<typeof getExamById>>>;
  if (isScheduleEdit) {
    const [existing] = await db.select().from(exams).where(eq(exams.id, examId));
    if (!existing) throw new AppError(404, 'Exam not found');
    if (role !== 'admin' && existing.teacherId !== userId) throw new AppError(403, 'Access denied');
    exam = existing;
  } else {
    exam = await assertExamOwner(examId, userId, role);
  }

  if (exam.status === 'closed') {
    throw new AppError(400, 'Cannot edit a closed exam');
  }

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (data.title) updates.title = data.title;
  if (data.description !== undefined) updates.description = data.description;
  if (data.durationMinutes !== undefined) updates.durationMinutes = data.durationMinutes;
  if (data.windowBufferMinutes !== undefined) updates.windowBufferMinutes = data.windowBufferMinutes;
  if (data.sebConfigKey !== undefined) updates.sebConfigKey = data.sebConfigKey;
  if (data.allowFileUpload !== undefined) updates.allowFileUpload = data.allowFileUpload;
  if (data.assessmentType !== undefined) updates.assessmentType = data.assessmentType;
  if (data.weightPercentage !== undefined) updates.weightPercentage = String(data.weightPercentage);
  if (data.sebSettings !== undefined) updates.sebSettings = data.sebSettings;
  if (data.startTime !== undefined || data.durationMinutes !== undefined) {
    const start = data.startTime !== undefined ? new Date(data.startTime) : exam.startTime;
    const duration = data.durationMinutes ?? exam.durationMinutes;
    if (data.startTime !== undefined) updates.startTime = start;
    updates.endTime = new Date(start.getTime() + duration * 60 * 1000);
  }

  const [updated] = await db
    .update(exams)
    .set(updates as any)
    .where(and(eq(exams.id, examId), ne(exams.status, 'closed')))
    .returning();

  if (!updated) {
    throw new AppError(409, 'The exam was closed before these changes could be saved.');
  }

  if (updated.status === 'active' && (
    updates.startTime !== undefined
    || updates.durationMinutes !== undefined
    || updates.windowBufferMinutes !== undefined
  )) {
    examScheduler.reschedule(updated);
    const { rescheduleExamRoomTimer } = await import('../socket/handlers');
    rescheduleExamRoomTimer(updated);
  }

  return updated;
}

export async function publishExam(examId: string, userId: string, role?: string) {
  const exam = await assertExamOwner(examId, userId, role);
  if (exam.status !== 'draft') {
    throw new AppError(400, 'Exam is already published or closed');
  }

  const token = randomHex(32);

  const [updated] = await db
    .update(exams)
    .set({ status: 'active', sebExamToken: token, updatedAt: new Date() })
    .where(eq(exams.id, examId))
    .returning();

  // Event-driven: schedule exact deadline auto-closure
  examScheduler.schedule(updated);

  return updated;
}

export async function regenerateExamToken(examId: string, userId: string, role?: string) {
  const exam = await assertExamOwner(examId, userId, role);
  if (exam.status === 'draft') {
    throw new AppError(400, 'Cannot regenerate token for a draft exam. Publish it first.');
  }

  const token = randomHex(32);

  const [updated] = await db
    .update(exams)
    .set({ sebExamToken: token, updatedAt: new Date() })
    .where(eq(exams.id, examId))
    .returning();

  return updated;
}

export async function closeExam(examId: string, userId: string, role?: string) {
  await assertExamOwner(examId, userId, role);
  const [updated] = await db
    .update(exams)
    .set({ status: 'closed', updatedAt: new Date() })
    .where(eq(exams.id, examId))
    .returning();

  // Cancel any scheduled timer
  examScheduler.cancel(examId);

  return updated;
}

/**
 * Republish a closed exam — only allowed while the exam window is still open.
 * (now <= endTime + windowBufferMinutes)
 */
export async function republishExam(examId: string, userId: string, role?: string) {
  const exam = await assertExamOwner(examId, userId, role);

  if (exam.status !== 'closed') {
    throw new AppError(400, 'Only closed exams can be republished');
  }

  const now = new Date();
  const bufferMs = exam.windowBufferMinutes * 60 * 1000;
  const deadline = new Date(exam.endTime.getTime() + bufferMs);

  if (now > deadline) {
    throw new AppError(403, 'The exam window has passed. Republishing is no longer allowed.');
  }

  const [updated] = await db
    .update(exams)
    .set({ status: 'active', updatedAt: new Date() })
    .where(eq(exams.id, examId))
    .returning();

  // Reschedule timer for remaining duration
  examScheduler.schedule(updated);

  return updated;
}

/**
 * Auto-close all active exams whose window has expired.
 * Called on a schedule from the server entry point.
 * Returns array of closed exam IDs for cleanup.
 */
export async function autoCloseExpiredExams(): Promise<string[]> {
  const now = new Date();
  const allActive = await db
    .select()
    .from(exams)
    .where(eq(exams.status, 'active'));

  const expired = allActive.filter((e) => {
    const bufferMs = e.windowBufferMinutes * 60 * 1000;
    const deadline = new Date(e.endTime.getTime() + bufferMs);
    return now > deadline;
  });

  if (expired.length === 0) return [];

  await Promise.all(
    expired.map((e) => {
      examScheduler.cancel(e.id);
      return db
        .update(exams)
        .set({ status: 'closed', updatedAt: new Date() })
        .where(eq(exams.id, e.id));
    }),
  );

  const expiredIds = expired.map((e) => e.id);
  console.log(`[scheduler] Auto-closed ${expired.length} expired exam(s): ${expiredIds.join(', ')}`);
  return expiredIds;
}

import { uploadPdfToDrive, deletePdfFromDrive, DriveCredentials, getDriveCredentialsFromUser } from './driveService';
import { getUserProfile } from './authService';

export async function deleteExam(examId: string, userId: string, role?: string) {
  const exam = await assertExamOwner(examId, userId, role);
  // Allow deletion regardless of exam status (including 'closed')

  if (exam.status === 'active') {
    throw new AppError(400, 'Cannot delete an active exam');
  }

  examScheduler.cancel(examId);

  if (exam.pdfPath) {
    const teacher = await getUserProfile(exam.teacherId);
    const creds = getDriveCredentialsFromUser(teacher);
    if (teacher && creds) {
      await deletePdfFromDrive(exam.pdfPath, creds);
    }
  }

  // Remove related submissions first to avoid FK constraint issues
  await db.delete(submissions).where(eq(submissions.examId, examId));

  // Remove any persisted room events (if cascade not present)
  try {
    await db.delete(examRoomEvents).where(eq(examRoomEvents.examId, examId));
  } catch (e) {
    // ignore if table doesn't exist or deletion fails; the DB may cascade
  }

  await db.delete(exams).where(eq(exams.id, examId));
}

export async function setPdfPath(examId: string, userId: string, pdfPath: string, role?: string) {
  const exam = await assertExamOwner(examId, userId, role);

  if (exam.pdfPath && exam.pdfPath !== pdfPath) {
    const teacher = await getUserProfile(exam.teacherId);
    const creds = getDriveCredentialsFromUser(teacher);
    if (teacher && creds) {
      await deletePdfFromDrive(exam.pdfPath, creds);
    }
  }

  await db.update(exams).set({ pdfPath, updatedAt: new Date() }).where(eq(exams.id, examId));
}

// ─── Questions ───────────────────────────────────────────────────────────────

export async function getQuestions(examId: string) {
  return db
    .select()
    .from(questions)
    .where(eq(questions.examId, examId))
    .orderBy(asc(questions.orderIndex));
}

export async function addQuestion(
  examId: string,
  data: {
    type: 'short_answer' | 'long_answer' | 'multiple_choice';
    prompt: string;
    options?: string[];
    marks: number;
    orderIndex?: number;
  },
) {
  const exam = await getExamById(examId);
  if (!exam) throw new AppError(404, 'Exam not found');
  if (exam.status === 'closed') {
    throw new AppError(400, 'Cannot add questions to a closed exam');
  }

  const existing = await getQuestions(examId);
  const nextIndex = data.orderIndex ?? existing.length;

  const [q] = await db
    .insert(questions)
    .values({
      examId,
      type: data.type,
      prompt: data.prompt,
      options: data.options ?? null,
      marks: data.marks,
      orderIndex: nextIndex,
    })
    .returning();

  return q;
}

export async function updateQuestion(
  questionId: string,
  userId: string,
  data: Partial<{
    type: 'short_answer' | 'long_answer' | 'multiple_choice';
    prompt: string;
    options: string[];
    marks: number;
  }>,
  role?: string,
) {
  const [q] = await db.select().from(questions).where(eq(questions.id, questionId));
  if (!q) throw new AppError(404, 'Question not found');

  const exam = await assertExamOwner(q.examId, userId, role);
  if (exam.status === 'closed') throw new AppError(400, 'Cannot edit questions of a closed exam');

  const [updated] = await db
    .update(questions)
    .set(data as any)
    .where(eq(questions.id, questionId))
    .returning();

  return updated;
}

export async function deleteQuestion(questionId: string, userId: string, role?: string) {
  const [q] = await db.select().from(questions).where(eq(questions.id, questionId));
  if (!q) throw new AppError(404, 'Question not found');

  const exam = await assertExamOwner(q.examId, userId, role);
  if (exam.status === 'closed') throw new AppError(400, 'Cannot delete questions of a closed exam');

  await db.delete(questions).where(eq(questions.id, questionId));
}

export async function reorderQuestions(examId: string, userId: string, orderedIds: string[], role?: string) {
  const exam = await assertExamOwner(examId, userId, role);
  if (exam.status === 'closed') throw new AppError(400, 'Cannot reorder questions of a closed exam');

  await Promise.all(
    orderedIds.map((id, index) =>
      db.update(questions).set({ orderIndex: index }).where(eq(questions.id, id)),
    ),
  );
}

