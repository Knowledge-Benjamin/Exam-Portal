import { eq, and, desc, sql, inArray, lt } from 'drizzle-orm';
import { db } from '../db/db';
import { submissions, submissionFiles } from '../db/schema';
import { AppError } from '../middleware/errorHandler';
import { htmlToPlain } from '../utils/html';
import { assertExamAcceptingSubmissions } from './examService';
import { MAX_SUBMISSION_FILES } from '../utils/fileTypes';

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

export async function getSubmissionFiles(submissionId: string) {
  return db
    .select({
      id: submissionFiles.id,
      fileName: submissionFiles.fileName,
      fileType: submissionFiles.fileType,
      fileSize: submissionFiles.fileSize,
      createdAt: submissionFiles.createdAt,
    })
    .from(submissionFiles)
    .where(eq(submissionFiles.submissionId, submissionId))
    .orderBy(submissionFiles.createdAt);
}

export async function getLatestSubmissionFileRecord(submissionId: string) {
  const [file] = await db
    .select()
    .from(submissionFiles)
    .where(eq(submissionFiles.submissionId, submissionId))
    .orderBy(desc(submissionFiles.createdAt))
    .limit(1);
  return file ?? null;
}

export async function getSubmissionFile(submissionId: string, fileId: string) {
  const [file] = await db
    .select()
    .from(submissionFiles)
    .where(and(
      eq(submissionFiles.submissionId, submissionId),
      eq(submissionFiles.id, fileId),
    ));
  return file ?? null;
}

export async function getSubmissionWithFiles(submissionId: string) {
  const submission = await getSubmissionById(submissionId);
  if (!submission) return null;
  const files = await getSubmissionFiles(submissionId);
  return { ...submission, submissionFiles: files };
}

export async function reserveSubmissionFileSlot(submissionId: string) {
  const [reserved] = await db
    .update(submissions)
    .set({
      submissionFileCount: sql`${submissions.submissionFileCount} + 1`,
      updatedAt: new Date(),
    })
    .where(and(
      eq(submissions.id, submissionId),
      eq(submissions.isFinal, false),
      lt(submissions.submissionFileCount, MAX_SUBMISSION_FILES),
    ))
    .returning({ id: submissions.id });

  if (reserved) return;

  const submission = await getSubmissionById(submissionId);
  if (!submission) throw new AppError(404, 'Submission record not found');
  if (submission.isFinal) throw new AppError(400, 'Cannot upload files after final submission');
  throw new AppError(400, `A maximum of ${MAX_SUBMISSION_FILES} files may be attached to one submission.`);
}

export async function releaseSubmissionFileSlot(submissionId: string) {
  await db
    .update(submissions)
    .set({
      submissionFileCount: sql`${submissions.submissionFileCount} - 1`,
      updatedAt: new Date(),
    })
    .where(and(
      eq(submissions.id, submissionId),
      sql`${submissions.submissionFileCount} > 0`,
    ));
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
  const [attachment] = await db
    .insert(submissionFiles)
    .values({
      submissionId,
      driveFileId: fileId,
      fileName,
      fileType,
      fileSize,
    })
    .returning({
      id: submissionFiles.id,
      fileName: submissionFiles.fileName,
      fileType: submissionFiles.fileType,
      fileSize: submissionFiles.fileSize,
      createdAt: submissionFiles.createdAt,
    });

  try {
    const [updated] = await db
      .update(submissions)
      .set({
        submissionFileId: fileId,
        submissionFileName: fileName,
        submissionFileType: fileType,
        submissionFileSize: fileSize,
        updatedAt: new Date(),
      })
      .where(and(
        eq(submissions.id, submissionId),
        eq(submissions.isFinal, false),
      ))
      .returning({ id: submissions.id });

    if (!updated) throw new AppError(400, 'Cannot attach files after final submission');
    return attachment;
  } catch (err) {
    await db.delete(submissionFiles).where(eq(submissionFiles.id, attachment.id));
    throw err;
  }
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

  const attachmentRows = rows.length > 0
    ? await db
      .select({
        id: submissionFiles.id,
        submissionId: submissionFiles.submissionId,
        fileName: submissionFiles.fileName,
        fileType: submissionFiles.fileType,
        fileSize: submissionFiles.fileSize,
        createdAt: submissionFiles.createdAt,
      })
      .from(submissionFiles)
      .where(inArray(submissionFiles.submissionId, rows.map((row) => row.id)))
      .orderBy(submissionFiles.createdAt)
    : [];
  const attachmentsBySubmission = new Map<string, typeof attachmentRows>();
  for (const attachment of attachmentRows) {
    const current = attachmentsBySubmission.get(attachment.submissionId) ?? [];
    current.push(attachment);
    attachmentsBySubmission.set(attachment.submissionId, current);
  }

  // Ensure freeformPlain is present in results for teacher views
  return rows.map(r => {
    try {
      const ans = (r as any).answers ?? {};
      if (typeof ans.freeform === 'string' && !ans.freeformPlain) {
        (r as any).answers = { ...ans, freeformPlain: htmlToPlain(ans.freeform) };
      }
    } catch {
      // ignore and return row as-is
    }
    return {
      ...r,
      submissionFiles: (attachmentsBySubmission.get(r.id) ?? []).map(({ submissionId: _submissionId, ...file }) => file),
    };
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
