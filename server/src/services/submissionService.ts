import { eq, and, desc, sql } from 'drizzle-orm';
import { db } from '../db/db';
import { submissions } from '../db/schema';
import { AppError } from '../middleware/errorHandler';
import { htmlToPlain } from '../utils/html';
import { assertExamAcceptingSubmissions } from './examService';

export async function findActiveSubmissionByRegNumber(
  examId: string,
  studentRegNumber: string,
) {
  const normalizedRegNumber = studentRegNumber.trim().toLowerCase();

  const [submission] = await db
    .select()
    .from(submissions)
    .where(
      and(
        eq(submissions.examId, examId),
        sql`LOWER(${submissions.studentRegNumber}) = ${normalizedRegNumber}`,
        eq(submissions.isFinal, false),
      ),
    )
    .orderBy(desc(submissions.createdAt))
    .limit(1);

  return submission ?? null;
}

export async function findLatestSubmissionByRegNumber(
  examId: string,
  studentRegNumber: string,
) {
  const normalizedRegNumber = studentRegNumber.trim().toLowerCase();

  const [submission] = await db
    .select()
    .from(submissions)
    .where(
      and(
        eq(submissions.examId, examId),
        sql`LOWER(${submissions.studentRegNumber}) = ${normalizedRegNumber}`,
      ),
    )
    .orderBy(desc(submissions.createdAt))
    .limit(1);

  return submission ?? null;
}

export async function createSubmission(
  examId: string,
  studentName: string,
  studentRegNumber: string,
  ipAddress: string,
) {
  const [created] = await db
    .insert(submissions)
    .values({ 
      examId, 
      studentName, 
      studentRegNumber, 
      answers: {}, 
      ipAddress 
    })
    .returning();

  return created;
}

export async function getSubmissionById(submissionId: string) {
  const [row] = await db
    .select()
    .from(submissions)
    .where(eq(submissions.id, submissionId));
  return row ?? null;
}

export async function saveAnswers(
  submissionId: string,
  answers: Record<string, string>,
  sebHash: string,
  forensics?: any[],
) {
  const existing = await getSubmissionById(submissionId);

  if (!existing) throw new AppError(404, 'Submission record not found');
  if (existing.isFinal) throw new AppError(400, 'Exam already submitted');
  await assertExamAcceptingSubmissions(existing.examId, true);

  // ensure we store a plain-text copy of any freeform HTML for teacher views
  const answersToStore = { ...answers } as Record<string, any>;
  if (typeof answersToStore.freeform === 'string') {
    answersToStore.freeformPlain = htmlToPlain(answersToStore.freeform);
  }

  const updates: Record<string, any> = {
    answers: answersToStore,
    sebRequestHash: sebHash,
    updatedAt: new Date(),
  };

  if (Array.isArray(forensics) && forensics.length > 0) {
    const existingTimeline = Array.isArray(existing.forensicsTimeline) ? existing.forensicsTimeline : [];
    const existingIds = new Set(existingTimeline.map((e: any) => e.id));
    const newItems = forensics.filter((e: any) => e && e.id && !existingIds.has(e.id));
    updates.forensicsTimeline = [...existingTimeline, ...newItems];
  }

  const [updated] = await db
    .update(submissions)
    .set(updates)
    .where(eq(submissions.id, existing.id))
    .returning();

  return updated;
}

export async function saveForensicEvents(submissionId: string, newEvents: any[]) {
  const existing = await getSubmissionById(submissionId);
  if (!existing) return null;

  const existingTimeline = Array.isArray(existing.forensicsTimeline) ? existing.forensicsTimeline : [];
  const existingIds = new Set(existingTimeline.map((e: any) => e.id));
  const newItems = (newEvents || []).filter((e: any) => e && e.id && !existingIds.has(e.id));

  if (newItems.length === 0) return existing;

  const [updated] = await db
    .update(submissions)
    .set({
      forensicsTimeline: [...existingTimeline, ...newItems],
      updatedAt: new Date(),
    })
    .where(eq(submissions.id, existing.id))
    .returning();

  return updated;
}

export async function saveSubmissionFile(
  submissionId: string,
  fileId: string,
  fileName: string,
  fileType: string,
  fileSize: number,
) {
  const existing = await getSubmissionById(submissionId);

  if (!existing) throw new AppError(404, 'Submission record not found');
  if (existing.isFinal) throw new AppError(400, 'Exam already submitted');
  await assertExamAcceptingSubmissions(existing.examId);

  const [updated] = await db
    .update(submissions)
    .set({
      submissionFileId: fileId,
      submissionFileName: fileName,
      submissionFileType: fileType,
      submissionFileSize: fileSize,
      updatedAt: new Date(),
    })
    .where(eq(submissions.id, existing.id))
    .returning();

  return updated;
}

export async function finalSubmit(
  submissionId: string,
  answers: Record<string, string>,
  sebHash: string,
  forcedSubmit: boolean = false,
  forensics?: any[],
) {
  const existing = await getSubmissionById(submissionId);

  if (!existing) throw new AppError(404, 'Submission record not found');
  if (existing.isFinal) return existing;
  if (!forcedSubmit) await assertExamAcceptingSubmissions(existing.examId, true);

  // store plain-text copy for freeform HTML
  const answersToStore = { ...answers } as Record<string, any>;
  if (typeof answersToStore.freeform === 'string') {
    answersToStore.freeformPlain = htmlToPlain(answersToStore.freeform);
  }

  const updates: Record<string, any> = {
    answers: answersToStore,
    isFinal: true,
    submittedAt: new Date(),
    forcedSubmit,
    sebRequestHash: sebHash,
    updatedAt: new Date(),
  };

  if (Array.isArray(forensics) && forensics.length > 0) {
    const existingTimeline = Array.isArray(existing.forensicsTimeline) ? existing.forensicsTimeline : [];
    const existingIds = new Set(existingTimeline.map((e: any) => e.id));
    const newItems = forensics.filter((e: any) => e && e.id && !existingIds.has(e.id));
    updates.forensicsTimeline = [...existingTimeline, ...newItems];
  }

  const [updated] = await db
    .update(submissions)
    .set(updates)
    .where(and(eq(submissions.id, existing.id), eq(submissions.isFinal, false)))
    .returning();

  if (updated) return updated;

  const latest = await getSubmissionById(existing.id);
  if (latest?.isFinal) return latest;
  throw new AppError(409, 'Submission could not be finalized. Your answers are still available; please try again.');
}

export async function getAllSubmissions(examId: string) {
  const rows = await db
    .select({
      id: submissions.id,
      studentName: submissions.studentName,
      studentRegNumber: submissions.studentRegNumber,
      answers: submissions.answers,
      isFinal: submissions.isFinal,
      submittedAt: submissions.submittedAt,
      marksAwarded: submissions.marksAwarded,
      teacherNote: submissions.teacherNote,
      submissionFileId: submissions.submissionFileId,
      submissionFileName: submissions.submissionFileName,
      submissionFileType: submissions.submissionFileType,
      submissionFileSize: submissions.submissionFileSize,
      forensicsTimeline: submissions.forensicsTimeline,
      createdAt: submissions.createdAt,
      updatedAt: submissions.updatedAt,
    })
    .from(submissions)
    .where(eq(submissions.examId, examId));

  // Ensure freeformPlain is present in results for teacher views
  return rows.map(r => {
    try {
      const ans = (r as any).answers ?? {};
      if (typeof ans.freeform === 'string' && !ans.freeformPlain) {
        (r as any).answers = { ...ans, freeformPlain: htmlToPlain(ans.freeform) };
      }
    } catch (e) {
      // ignore and return row as-is
    }
    return r;
  });
}

export async function markSubmission(
  submissionId: string,
  marksAwarded: number,
  teacherNote?: string,
) {
  const [updated] = await db
    .update(submissions)
    .set({ marksAwarded, teacherNote, updatedAt: new Date() })
    .where(eq(submissions.id, submissionId))
    .returning();

  if (!updated) throw new AppError(404, 'Submission not found');
  return updated;
}

export async function forceSubmitAll(examId: string) {
  await db
    .update(submissions)
    .set({ isFinal: true, submittedAt: new Date(), forcedSubmit: true, updatedAt: new Date() })
    .where(and(eq(submissions.examId, examId), eq(submissions.isFinal, false)));
}
