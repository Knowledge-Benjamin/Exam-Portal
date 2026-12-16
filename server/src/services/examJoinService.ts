import { and, asc, desc, eq, inArray, isNull, lt } from 'drizzle-orm';
import { db } from '../db/db';
import { examJoinRequests, exams } from '../db/schema';
import { AppError } from '../middleware/errorHandler';
import { randomHex, sha256, timingSafeEqual } from '../utils/crypto';
import { signExamToken } from '../utils/token';
import { assertExamAcceptingSubmissions } from './examService';
import {
  createSubmission,
  findLatestSubmissionByRegNumber,
  getSubmissionById,
} from './submissionService';

export async function createExamJoinRequest(
  examId: string,
  studentName: string,
  studentRegNumber: string,
  ipAddress: string,
) {
  await assertExamAcceptingSubmissions(examId);

  const existing = await findLatestSubmissionByRegNumber(examId, studentRegNumber);
  if (existing?.isFinal) {
    throw new AppError(
      403,
      'You have already submitted your work for this exam. Submitted work cannot be reopened while the exam is active.',
    );
  }

  const requestToken = randomHex();
  const [request] = await db
    .insert(examJoinRequests)
    .values({
      examId,
      studentName,
      studentRegNumber,
      requestTokenHash: sha256(requestToken),
      isRejoin: Boolean(existing),
      ipAddress,
    })
    .returning({ id: examJoinRequests.id });

  return { requestId: request.id, requestToken, isRejoin: Boolean(existing) };
}

export async function getExamJoinRequestStatus(
  examId: string,
  requestId: string,
  requestToken: string,
  studentName: string,
  studentRegNumber: string,
) {
  const [request] = await db
    .select()
    .from(examJoinRequests)
    .where(eq(examJoinRequests.id, requestId));

  if (
    !request ||
    request.examId !== examId ||
    !timingSafeEqual(sha256(requestToken), request.requestTokenHash)
  ) {
    throw new AppError(404, 'Join request not found');
  }

  if (
    request.studentName.trim().toLowerCase() !== studentName.trim().toLowerCase() ||
    request.studentRegNumber.trim().toLowerCase() !== studentRegNumber.trim().toLowerCase()
  ) {
    throw new AppError(403, 'The name and registration number do not match this join request.');
  }

  if (request.status === 'approved') {
    if (!request.submissionId) {
      throw new AppError(500, 'Approved join request has no submission record');
    }
    const submission = await getSubmissionById(request.submissionId);
    if (!submission) {
      throw new AppError(500, 'Approved join request submission was not found');
    }
    if (submission?.isFinal) return { status: 'completed' };
    await assertExamAcceptingSubmissions(examId);
  }

  if (request.status !== 'approved' || !request.submissionId) {
    return { status: request.status };
  }

  return {
    status: request.status,
    examId: request.examId,
    examToken: signExamToken({
      submissionId: request.submissionId,
      examId: request.examId,
    }),
    studentName: request.studentName,
    studentRegNumber: request.studentRegNumber,
  };
}

export async function listExamJoinRequests(examId: string) {
  const approvalLeaseExpiredAt = new Date(Date.now() - 5 * 60 * 1000);
  await db
    .update(examJoinRequests)
    .set({ status: 'pending', decidedBy: null, updatedAt: new Date() })
    .where(and(
      eq(examJoinRequests.examId, examId),
      eq(examJoinRequests.status, 'approving'),
      lt(examJoinRequests.updatedAt, approvalLeaseExpiredAt),
    ));

  return db
    .select({
      id: examJoinRequests.id,
      studentName: examJoinRequests.studentName,
      studentRegNumber: examJoinRequests.studentRegNumber,
      status: examJoinRequests.status,
      isRejoin: examJoinRequests.isRejoin,
      createdAt: examJoinRequests.createdAt,
    })
    .from(examJoinRequests)
    .where(and(
      eq(examJoinRequests.examId, examId),
      inArray(examJoinRequests.status, ['pending', 'approving']),
    ))
    .orderBy(desc(examJoinRequests.createdAt));
}

export async function listJoinRequestsForUser(userId: string, isAdmin: boolean) {
  const approvalLeaseExpiredAt = new Date(Date.now() - 5 * 60 * 1000);
  const staleApprovalConditions = [
    eq(examJoinRequests.status, 'approving'),
    lt(examJoinRequests.updatedAt, approvalLeaseExpiredAt),
  ];
  if (!isAdmin) staleApprovalConditions.push(
    inArray(
      examJoinRequests.examId,
      db.select({ id: exams.id }).from(exams).where(eq(exams.teacherId, userId)),
    ),
  );

  await db
    .update(examJoinRequests)
    .set({ status: 'pending', decidedBy: null, updatedAt: new Date() })
    .where(and(...staleApprovalConditions));

  const requestConditions = [
    inArray(examJoinRequests.status, ['pending', 'approving']),
    eq(exams.status, 'active'),
    isNull(exams.archivedAt),
  ];
  if (!isAdmin) requestConditions.push(eq(exams.teacherId, userId));

  return db
    .select({
      id: examJoinRequests.id,
      examId: exams.id,
      examTitle: exams.title,
      courseCode: exams.erpCourseCode,
      studentName: examJoinRequests.studentName,
      studentRegNumber: examJoinRequests.studentRegNumber,
      status: examJoinRequests.status,
      isRejoin: examJoinRequests.isRejoin,
      createdAt: examJoinRequests.createdAt,
    })
    .from(examJoinRequests)
    .innerJoin(exams, eq(examJoinRequests.examId, exams.id))
    .where(and(...requestConditions))
    .orderBy(asc(examJoinRequests.createdAt));
}

export async function approveExamJoinRequest(
  examId: string,
  requestId: string,
  staffUserId: string,
) {
  await assertExamAcceptingSubmissions(examId);

  const [claimed] = await db
    .update(examJoinRequests)
    .set({ status: 'approving', decidedBy: staffUserId, updatedAt: new Date() })
    .where(and(
      eq(examJoinRequests.id, requestId),
      eq(examJoinRequests.examId, examId),
      eq(examJoinRequests.status, 'pending'),
    ))
    .returning();

  if (!claimed) throw new AppError(409, 'This join request is no longer pending');

  try {
    const existing = await findLatestSubmissionByRegNumber(examId, claimed.studentRegNumber);
    if (existing?.isFinal) {
      throw new AppError(403, 'This candidate has already submitted the exam');
    }

    const submission = existing ?? await createSubmission(
      examId,
      claimed.studentName,
      claimed.studentRegNumber,
      claimed.ipAddress ?? '',
    );

    await db
      .update(examJoinRequests)
      .set({
        status: 'approved',
        submissionId: submission.id,
        decidedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(examJoinRequests.id, claimed.id));

    return { submissionId: submission.id };
  } catch (err) {
    await db
      .update(examJoinRequests)
      .set({ status: 'pending', decidedBy: null, updatedAt: new Date() })
      .where(eq(examJoinRequests.id, claimed.id));
    throw err;
  }
}

export async function rejectExamJoinRequest(
  examId: string,
  requestId: string,
  staffUserId: string,
) {
  const [rejected] = await db
    .update(examJoinRequests)
    .set({ status: 'rejected', decidedBy: staffUserId, decidedAt: new Date(), updatedAt: new Date() })
    .where(and(
      eq(examJoinRequests.id, requestId),
      eq(examJoinRequests.examId, examId),
      eq(examJoinRequests.status, 'pending'),
    ))
    .returning({ id: examJoinRequests.id });

  if (!rejected) throw new AppError(409, 'This join request is no longer pending');
}
