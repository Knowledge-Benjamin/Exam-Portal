import { eq, and, asc, desc, sql, inArray, isNull, lt } from 'drizzle-orm';
import { db } from '../db/db';
import { examRoomEvents, submissions, submissionFiles } from '../db/schema';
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

  const [updated] = await db
    .update(submissions)
    .set(updates)
    .where(and(
      eq(submissions.id, submissionId),
      eq(submissions.isFinal, false),
    ))
    .returning();

  if (!updated) throw new AppError(400, 'Exam already submitted');

  if (Array.isArray(forensics) && forensics.length > 0) {
    await saveForensicEvents(submissionId, forensics);
  }

  return updated;
}

export async function saveForensicEvents(submissionId: string, newEvents: any[]) {
  const newItems = (newEvents || []).filter((event: any) =>
    event && typeof event.id === 'string' && event.id.length > 0,
  );
  if (newItems.length === 0) {
    const existing = await getSubmissionById(submissionId);
    if (!existing) throw new AppError(404, 'Submission not found');
    return existing;
  }

  const serializedEvents = JSON.stringify(newItems);
  const [updated] = await db
    .update(submissions)
    .set({
      forensicsTimeline: sql`
        COALESCE(${submissions.forensicsTimeline}, '[]'::jsonb)
        || COALESCE((
          SELECT jsonb_agg(filtered.event ORDER BY filtered.ordinality)
          FROM (
            SELECT DISTINCT ON (incoming.event->>'id')
              incoming.event,
              incoming.ordinality
            FROM jsonb_array_elements(${serializedEvents}::jsonb)
              WITH ORDINALITY AS incoming(event, ordinality)
            WHERE incoming.event->>'id' IS NOT NULL
              AND NOT EXISTS (
                SELECT 1
                FROM jsonb_array_elements(COALESCE(${submissions.forensicsTimeline}, '[]'::jsonb))
                  AS existing(event)
                WHERE existing.event->>'id' = incoming.event->>'id'
              )
            ORDER BY incoming.event->>'id', incoming.ordinality
          ) AS filtered
        ), '[]'::jsonb)
      `,
      updatedAt: new Date(),
    })
    .where(eq(submissions.id, submissionId))
    .returning();

  if (!updated) throw new AppError(404, 'Submission not found');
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

  const [updated] = await db
    .update(submissions)
    .set(updates)
    .where(and(eq(submissions.id, existing.id), eq(submissions.isFinal, false)))
    .returning();

  if (updated) {
    if (Array.isArray(forensics) && forensics.length > 0) {
      await saveForensicEvents(submissionId, forensics);
      return (await getSubmissionById(submissionId)) ?? updated;
    }
    return updated;
  }

  const latest = await getSubmissionById(existing.id);
  if (latest?.isFinal) {
    if (Array.isArray(forensics) && forensics.length > 0) {
      await saveForensicEvents(submissionId, forensics);
      return (await getSubmissionById(submissionId)) ?? latest;
    }
    return latest;
  }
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
      forcedSubmit: submissions.forcedSubmit,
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
  const roomEventRows = rows.length > 0
    ? await db
      .select({
        id: examRoomEvents.id,
        submissionId: examRoomEvents.submissionId,
        type: examRoomEvents.type,
        timestamp: examRoomEvents.timestamp,
        message: examRoomEvents.message,
      })
      .from(examRoomEvents)
      .where(inArray(examRoomEvents.submissionId, rows.map((row) => row.id)))
      .orderBy(asc(examRoomEvents.timestamp))
    : [];
  const attachmentsBySubmission = new Map<string, typeof attachmentRows>();
  for (const attachment of attachmentRows) {
    const current = attachmentsBySubmission.get(attachment.submissionId) ?? [];
    current.push(attachment);
    attachmentsBySubmission.set(attachment.submissionId, current);
  }
  const roomEventsBySubmission = new Map<string, typeof roomEventRows>();
  for (const event of roomEventRows) {
    const current = roomEventsBySubmission.get(event.submissionId) ?? [];
    current.push(event);
    roomEventsBySubmission.set(event.submissionId, current);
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
      forensicsTimeline: [
        ...(Array.isArray(r.forensicsTimeline) ? r.forensicsTimeline : []),
        ...(roomEventsBySubmission.get(r.id) ?? []).map((event) => ({
          id: `room_${event.id}`,
          type: event.type === 'joined'
            ? 'join'
            : event.type === 'reconnected'
              ? 'reconnect'
              : 'left',
          timestamp: event.timestamp.toISOString(),
          title: event.type === 'joined'
            ? 'Joined exam room'
            : event.type === 'reconnected'
              ? 'Reconnected to exam room'
              : 'Disconnected from exam room',
          description: event.message,
          severity: 'info',
          metadata: { source: 'server_presence', roomEventId: event.id },
        })),
      ],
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
  return db
    .update(submissions)
    .set({ isFinal: true, submittedAt: new Date(), forcedSubmit: true, updatedAt: new Date() })
    .where(and(eq(submissions.examId, examId), eq(submissions.isFinal, false)))
    .returning({
      id: submissions.id,
      studentName: submissions.studentName,
      studentRegNumber: submissions.studentRegNumber,
      submittedAt: submissions.submittedAt,
    });
}

export async function reopenForcedSubmission(submissionId: string) {
  const existing = await getSubmissionById(submissionId);
  if (!existing) throw new AppError(404, 'Submission not found');
  if (!existing.isFinal || !existing.forcedSubmit) {
    throw new AppError(400, 'Only a submission forced by the exam timer can be reopened.');
  }
  if (existing.marksAwarded !== null) {
    throw new AppError(400, 'A marked submission cannot be reopened.');
  }

  await assertExamAcceptingSubmissions(existing.examId);

  const [reopened] = await db
    .update(submissions)
    .set({
      isFinal: false,
      submittedAt: null,
      forcedSubmit: false,
      updatedAt: new Date(),
    })
    .where(and(
      eq(submissions.id, submissionId),
      eq(submissions.isFinal, true),
      eq(submissions.forcedSubmit, true),
      isNull(submissions.marksAwarded),
    ))
    .returning();

  if (!reopened) {
    throw new AppError(409, 'This submission changed and can no longer be reopened.');
  }

  return reopened;
}
