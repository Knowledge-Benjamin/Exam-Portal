import { Server, Socket } from 'socket.io';
import { asc, desc, eq } from 'drizzle-orm';
import { db } from '../db/db';
import { examRoomEvents, exams, users } from '../db/schema';
import { verifyAccessToken, verifyExamToken } from '../utils/token';
import { saveAnswers, saveForensicEvents, forceSubmitAll, getSubmissionById } from '../services/submissionService';
import { assertExamOwner, getExamById } from '../services/examService';
import { getExamJoinRequestStatus } from '../services/examJoinService';
import { forensicEventSchema, saveAnswersSchema } from '../utils/validators';

interface AuthenticatedSocket extends Socket {
  submissionId?: string;
  examId: string;
  userId?: string;
  userRole?: 'admin' | 'teacher' | 'student';
  watchJoinRequests?: boolean;
  watchJoinRequest?: boolean;
  joinRequestId?: string;
  initialJoinRequestStatus?: Awaited<ReturnType<typeof getExamJoinRequestStatus>>;
}

interface TimerHandle {
  interval: ReturnType<typeof setInterval>;
  forceSubmitTimeout: ReturnType<typeof setTimeout>;
  forceSaveTimeout?: ReturnType<typeof setTimeout>;
}

interface StudentPresence {
  submissionId: string;
  studentName: string;
  studentRegNumber: string;
  firstJoinedAt: Date;
  lastSeenAt: Date;
  sockets: Set<string>;
}

interface RoomEvent {
  type: 'joined' | 'left' | 'reconnected' | 'broadcast' | 'whisper' | 'activity';
  submissionId: string;
  studentName: string;
  studentRegNumber: string;
  timestamp: string;
  message: string;
}

const activeTimers = new Map<string, TimerHandle>();
const timerGenerations = new Map<string, number>();
const examRoomPresence = new Map<string, Map<string, StudentPresence>>();
const examRoomLogs = new Map<string, RoomEvent[]>();
const MAX_ROOM_LOGS = 100;

const teacherRoomName = (examId: string) => `exam:${examId}:teachers`;
const joinRequestsUserRoomName = (userId: string) => `join-requests:user:${userId}`;
const joinRequestsAdminRoomName = 'join-requests:admins';
const joinRequestRoomName = (requestId: string) => `join-request:${requestId}`;
let ioInstance: Server | null = null;

export function notifyJoinRequestChanged(input: {
  examId: string;
  teacherId: string;
  requestId: string;
  status?: 'approved' | 'rejected';
  examStartsAt?: string;
  examAccessOpensAt?: string;
}): void {
  if (!ioInstance) return;

  const queueUpdate = { examId: input.examId, requestId: input.requestId };
  ioInstance.to(joinRequestsUserRoomName(input.teacherId)).emit('join-requests:changed', queueUpdate);
  ioInstance.to(joinRequestsAdminRoomName).emit('join-requests:changed', queueUpdate);
  ioInstance.to(teacherRoomName(input.examId)).emit('join-requests:changed', queueUpdate);

  if (input.status) {
    const statusUpdate = {
      requestId: input.requestId,
      status: input.status,
      examId: input.examId,
      examStartsAt: input.examStartsAt,
      examAccessOpensAt: input.examAccessOpensAt,
    };
    ioInstance.to(joinRequestRoomName(input.requestId)).emit('join-request:status', statusUpdate);
  }
}

async function getTeacherDisplayName(userId?: string): Promise<string> {
  if (!userId) return 'Exam Invigilator';
  try {
    const [u] = await db
      .select({ fullName: users.fullName })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    return u?.fullName || 'Exam Invigilator';
  } catch {
    return 'Exam Invigilator';
  }
}

export function notifyStudentSubmitted(
  examId: string,
  submissionId: string,
  studentName: string,
  studentRegNumber: string,
  forcedSubmit = false,
  submittedAt: Date | string | null = new Date(),
): void {
  if (!ioInstance) return;
  ioInstance.to(teacherRoomName(examId)).emit('exam:submission:status', {
    submissionId,
    status: forcedSubmit ? 'auto_submitted' : 'submitted',
    studentName,
    studentRegNumber,
    submittedAt: submittedAt instanceof Date ? submittedAt.toISOString() : submittedAt,
  });
}

export function notifyStudentLeft(examId: string, submissionId: string): void {
  if (!ioInstance) return;

  const presence = getPresenceMap(examId).get(submissionId);
  if (!presence || presence.sockets.size === 0) return;

  const socketIds = Array.from(presence.sockets);
  presence.sockets.clear();
  const now = new Date();
  presence.lastSeenAt = now;
  pushRoomEvent(ioInstance, examId, {
    type: 'left',
    submissionId,
    studentName: presence.studentName,
    studentRegNumber: presence.studentRegNumber,
    timestamp: now.toISOString(),
    message: `${presence.studentName} submitted and left the exam room`,
  });

  for (const socketId of socketIds) {
    ioInstance.sockets.sockets.get(socketId)?.disconnect(true);
  }
}

export function cleanupExamRoomData(examId: string): void {
  clearExamTimers(examId);
  cleanupExamRoomPresence(examId);
}

export function cleanupExamRoomPresence(examId: string): void {
  examRoomPresence.delete(examId);
  examRoomLogs.delete(examId);
  console.info('[socket] cleaned up exam room data:', { examId });
}

function clearExamTimers(examId: string): void {
  timerGenerations.set(examId, (timerGenerations.get(examId) ?? 0) + 1);
  const timer = activeTimers.get(examId);
  if (!timer) return;
  clearInterval(timer.interval);
  clearTimeout(timer.forceSubmitTimeout);
  if (timer.forceSaveTimeout) clearTimeout(timer.forceSaveTimeout);
  activeTimers.delete(examId);
}

function getPresenceMap(examId: string) {
  if (!examRoomPresence.has(examId)) {
    examRoomPresence.set(examId, new Map());
  }
  return examRoomPresence.get(examId)!;
}

function getRoomLogs(examId: string) {
  if (!examRoomLogs.has(examId)) {
    examRoomLogs.set(examId, []);
  }
  return examRoomLogs.get(examId)!;
}

function buildRoomState(examId: string) {
  const map = getPresenceMap(examId);
  const participants = Array.from(map.values()).map((presence) => ({
    submissionId: presence.submissionId,
    studentName: presence.studentName,
    studentRegNumber: presence.studentRegNumber,
    firstJoinedAt: presence.firstJoinedAt.toISOString(),
    lastSeenAt: presence.lastSeenAt.toISOString(),
    isConnected: presence.sockets.size > 0,
    connections: presence.sockets.size,
  }));
  const currentCount = participants.filter((participant) => participant.isConnected).length;
  return { currentCount, participants };
}

function emitRoomState(io: Server, examId: string) {
  const state = buildRoomState(examId);
  io.to(teacherRoomName(examId)).emit('exam:room:state', state);
}

function pushRoomEvent(io: Server, examId: string, event: RoomEvent) {
  const logs = getRoomLogs(examId);
  logs.unshift(event);
  if (logs.length > MAX_ROOM_LOGS) logs.pop();
  io.to(teacherRoomName(examId)).emit('exam:room:event', event);
  io.to(teacherRoomName(examId)).emit('exam:room:logs', logs);
  emitRoomState(io, examId);
  void persistRoomEvent(examId, event).catch((err) => {
    console.error('[socket] failed to persist room event:', err);
  });
}

async function persistRoomEvent(examId: string, event: RoomEvent) {
  if (event.type !== 'joined' && event.type !== 'left' && event.type !== 'reconnected') {
    return;
  }
  await db.insert(examRoomEvents).values({
    examId,
    submissionId: event.submissionId,
    studentName: event.studentName,
    studentRegNumber: event.studentRegNumber,
    type: event.type,
    timestamp: new Date(event.timestamp),
    message: event.message,
  });
}

async function loadPersistedRoomLogs(examId: string) {
  if (examRoomLogs.has(examId)) {
    return getRoomLogs(examId);
  }

  const rows = await db
    .select({
      submissionId: examRoomEvents.submissionId,
      studentName: examRoomEvents.studentName,
      studentRegNumber: examRoomEvents.studentRegNumber,
      type: examRoomEvents.type,
      timestamp: examRoomEvents.timestamp,
      message: examRoomEvents.message,
    })
    .from(examRoomEvents)
    .where(eq(examRoomEvents.examId, examId))
    .orderBy(desc(examRoomEvents.createdAt))
    .limit(MAX_ROOM_LOGS);

  const logs = rows.map((row) => ({
    submissionId: row.submissionId,
    studentName: row.studentName,
    studentRegNumber: row.studentRegNumber,
    type: row.type,
    timestamp: row.timestamp.toISOString(),
    message: row.message,
  }));

  examRoomLogs.set(examId, logs);
  return logs;
}

async function loadPersistedRoomPresence(examId: string) {
  const rows = await db
    .select({
      submissionId: examRoomEvents.submissionId,
      studentName: examRoomEvents.studentName,
      studentRegNumber: examRoomEvents.studentRegNumber,
      timestamp: examRoomEvents.timestamp,
    })
    .from(examRoomEvents)
    .where(eq(examRoomEvents.examId, examId))
    .orderBy(asc(examRoomEvents.timestamp));

  const persistedPresence = new Map<string, StudentPresence>();
  for (const row of rows) {
    const presence = persistedPresence.get(row.submissionId);
    if (presence) {
      presence.studentName = row.studentName;
      presence.studentRegNumber = row.studentRegNumber;
      presence.lastSeenAt = row.timestamp;
    } else {
      persistedPresence.set(row.submissionId, {
        submissionId: row.submissionId,
        studentName: row.studentName,
        studentRegNumber: row.studentRegNumber,
        firstJoinedAt: row.timestamp,
        lastSeenAt: row.timestamp,
        sockets: new Set(),
      });
    }
  }

  const livePresence = getPresenceMap(examId);
  for (const [submissionId, presence] of persistedPresence) {
    if (!livePresence.has(submissionId)) {
      livePresence.set(submissionId, presence);
    }
  }
}

export function registerSocketHandlers(io: Server): void {
  ioInstance = io;
  io.use(async (socket, next) => {
    const rawCookieHeader = String(socket.handshake.headers.cookie ?? '');
    const cookieHeaderPresent = rawCookieHeader.length > 0;
    const joinRequestAuth = socket.handshake.auth?.watchJoinRequest;
    if (joinRequestAuth && typeof joinRequestAuth === 'object' && !Array.isArray(joinRequestAuth)) {
      const requestAuth = joinRequestAuth as Record<string, unknown>;
      const requestId = requestAuth.requestId;
      const requestToken = requestAuth.requestToken;
      const studentName = requestAuth.studentName;
      const studentRegNumber = requestAuth.studentRegNumber;
      if (
        typeof requestId !== 'string' || requestId.length < 1 || requestId.length > 120
        || typeof requestToken !== 'string' || requestToken.length < 1 || requestToken.length > 512
        || typeof studentName !== 'string' || studentName.length < 2 || studentName.length > 100
        || typeof studentRegNumber !== 'string' || studentRegNumber.length < 2 || studentRegNumber.length > 50
      ) {
        return next(new Error('Invalid join request credentials'));
      }

      try {
        const status = await getExamJoinRequestStatus(
          undefined,
          requestId,
          requestToken,
          studentName,
          studentRegNumber,
        );
        const authenticatedSocket = socket as AuthenticatedSocket;
        authenticatedSocket.watchJoinRequest = true;
        authenticatedSocket.joinRequestId = requestId;
        authenticatedSocket.initialJoinRequestStatus = status;
        return next();
      } catch {
        return next(new Error('Invalid or expired join request credentials'));
      }
    }

    let token = socket.handshake.auth?.examToken as string | undefined;
    let tokenSource = 'auth.examToken';

    if (!token) {
      const match = rawCookieHeader.match(/(?:^|;\s*)exam_token=([^;]+)/);
      if (match) {
        token = decodeURIComponent(match[1]);
        tokenSource = 'cookie';
      }
    }

    if (token) {
      try {
        const payload = verifyExamToken(token);
        (socket as AuthenticatedSocket).submissionId = payload.submissionId;
        (socket as AuthenticatedSocket).examId = payload.examId;
        (socket as AuthenticatedSocket).userRole = 'student';
        console.info('[socket] exam auth successful:', {
          tokenSource,
          examId: payload.examId,
          submissionId: payload.submissionId,
        });
        return next();
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Unknown error';
        console.warn('[socket] exam token verification failed:', errMsg);
      }
    }

    // Teacher/admin auth via access_token cookie or handshake auth token
    let accessToken: string | undefined = socket.handshake.auth?.token as string | undefined;
    let accessTokenSource: string | undefined = accessToken ? 'auth.token' : undefined;

    if (!accessToken) {
      const match = rawCookieHeader.match(/(?:^|;\s*)access_token=([^;]+)/);
      if (match) {
        accessToken = decodeURIComponent(match[1]);
        accessTokenSource = 'cookie';
      }
    }

    const requestedExamId = socket.handshake.auth?.watchExamId as string | undefined;
    const watchJoinRequests = socket.handshake.auth?.watchJoinRequests === true;

    if (!accessToken) {
      const err = new Error('No access token found. Please log in.');
      console.warn('[socket] teacher auth failed: missing access_token cookie', {
        cookieHeaderPresent,
        cookieHeader: cookieHeaderPresent ? '[present]' : '[missing]',
        requestedExamId,
      });
      return next(err);
    }

    if (!watchJoinRequests && !requestedExamId) {
      const err = new Error('Exam ID required for monitoring');
      console.warn('[socket] teacher auth failed: missing exam ID');
      return next(err);
    }

    try {
      const payload = verifyAccessToken(accessToken);
      if (payload.role !== 'teacher' && payload.role !== 'admin') {
        return next(new Error('Teacher access required'));
      }

      if (watchJoinRequests) {
        const authenticatedSocket = socket as AuthenticatedSocket;
        authenticatedSocket.userId = payload.sub;
        authenticatedSocket.userRole = payload.role;
        authenticatedSocket.watchJoinRequests = true;
        return next();
      }

      if (!requestedExamId) return next(new Error('Exam ID required for monitoring'));
      if (payload.role === 'teacher') {
        await assertExamOwner(requestedExamId, payload.sub);
      } else {
        const exam = await getExamById(requestedExamId);
        if (!exam) throw new Error('Exam not found');
      }

      (socket as AuthenticatedSocket).examId = requestedExamId;
      (socket as AuthenticatedSocket).userId = payload.sub;
      (socket as AuthenticatedSocket).userRole = payload.role;
      console.info('[socket] teacher auth successful:', {
        accessTokenSource,
        examId: requestedExamId,
        userId: payload.sub,
        role: payload.role,
      });
      next();
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Unknown error';
      console.warn('[socket] access token verification failed:', errMsg);
      next(new Error('Invalid or expired access token'));
    }
  });

  io.on('connection', async (socket: Socket) => {
    const s = socket as AuthenticatedSocket;
    if (s.watchJoinRequest && s.joinRequestId) {
      socket.join(joinRequestRoomName(s.joinRequestId));
      if (s.initialJoinRequestStatus) {
        socket.emit('join-request:status', {
          requestId: s.joinRequestId,
          ...s.initialJoinRequestStatus,
        });
      }
      return;
    }
    if (s.watchJoinRequests && s.userId) {
      socket.join(s.userRole === 'admin'
        ? joinRequestsAdminRoomName
        : joinRequestsUserRoomName(s.userId));
      return;
    }

    if (!s.examId) {
      socket.disconnect(true);
      return;
    }
    const room = `exam:${s.examId}`;

    // Teacher monitoring sockets are separate from student exam rooms
    if (s.userRole === 'teacher' || s.userRole === 'admin') {
      const teacherRoom = teacherRoomName(s.examId);
      socket.join(teacherRoom);
      startExamTimer(io, s.examId);
      try {
        await loadPersistedRoomLogs(s.examId);
      } catch (err) {
        console.error('[socket] failed to load persisted room logs:', err);
      }
      try {
        await loadPersistedRoomPresence(s.examId);
      } catch (err) {
        console.error('[socket] failed to load persisted room presence:', err);
      }
      socket.emit('exam:room:logs', getRoomLogs(s.examId));
      emitRoomState(io, s.examId);

      // Handle Global Proctor Announcement / Broadcast
      socket.on(
        'proctor:broadcast',
        async (payload: { message?: string; priority?: 'normal' | 'urgent' }) => {
          try {
            const rawMsg = typeof payload?.message === 'string' ? payload.message.trim() : '';
            if (!rawMsg) {
              socket.emit('proctor:error', { message: 'Announcement message cannot be empty' });
              return;
            }
            if (rawMsg.length > 1000) {
              socket.emit('proctor:error', { message: 'Message exceeds maximum length (1000 chars)' });
              return;
            }

            const teacherName = await getTeacherDisplayName(s.userId);
            const priority = payload?.priority === 'urgent' ? 'urgent' : 'normal';
            const now = new Date();
            const broadcastId = `bcast_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

            const announcementPayload = {
              id: broadcastId,
              examId: s.examId,
              type: 'broadcast' as const,
              senderName: teacherName,
              message: rawMsg,
              priority,
              timestamp: now.toISOString(),
            };

            // Emit to all students currently connected to this exam room
            io.to(`exam:${s.examId}`).emit('proctor:announcement', announcementPayload);

            // Echo to all teachers watching this exam
            io.to(teacherRoomName(s.examId)).emit('proctor:announcement', announcementPayload);

            // Record in live activity audit log
            pushRoomEvent(io, s.examId, {
              type: 'broadcast',
              submissionId: 'broadcast',
              studentName: 'All Examinees',
              studentRegNumber: 'GLOBAL',
              timestamp: now.toISOString(),
              message: `📢 Broadcast: "${rawMsg}"`,
            });

            socket.emit('proctor:broadcast:ack', { id: broadcastId, timestamp: now.toISOString() });
            console.info('[socket] proctor broadcast dispatched:', {
              examId: s.examId,
              teacherName,
              priority,
            });
          } catch (err: any) {
            console.error('[socket] broadcast error:', err);
            socket.emit('proctor:error', { message: 'Failed to dispatch broadcast' });
          }
        },
      );

      // Handle Targeted Proctor "Live Whisper" to an individual examinee
      socket.on(
        'proctor:whisper',
        async (payload: { submissionId?: string; message?: string; priority?: 'normal' | 'urgent' }) => {
          try {
            const rawMsg = typeof payload?.message === 'string' ? payload.message.trim() : '';
            const targetSubmissionId =
              typeof payload?.submissionId === 'string' ? payload.submissionId.trim() : '';

            if (!targetSubmissionId) {
              socket.emit('proctor:error', { message: 'Target examinee submissionId is required' });
              return;
            }
            if (!rawMsg) {
              socket.emit('proctor:error', { message: 'Whisper message cannot be empty' });
              return;
            }
            if (rawMsg.length > 1000) {
              socket.emit('proctor:error', { message: 'Message exceeds maximum length (1000 chars)' });
              return;
            }

            const presenceMap = getPresenceMap(s.examId);
            const presence = presenceMap.get(targetSubmissionId);
            let studentName = presence?.studentName;
            let studentRegNumber = presence?.studentRegNumber;

            if (!studentName) {
              const sub = await getSubmissionById(targetSubmissionId).catch(() => null);
              if (sub) {
                studentName = sub.studentName ?? 'Examinee';
                studentRegNumber = sub.studentRegNumber ?? 'ID';
              } else {
                studentName = 'Examinee';
                studentRegNumber = 'ID';
              }
            }

            const teacherName = await getTeacherDisplayName(s.userId);
            const priority = payload?.priority === 'urgent' ? 'urgent' : 'normal';
            const now = new Date();
            const whisperId = `whisp_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

            const whisperPayload = {
              id: whisperId,
              examId: s.examId,
              type: 'whisper' as const,
              submissionId: targetSubmissionId,
              senderName: teacherName,
              studentName,
              studentRegNumber,
              message: rawMsg,
              priority,
              timestamp: now.toISOString(),
            };

            // Dispatch strictly to that student's private socket room
            const privateStudentRoom = `exam:${s.examId}:student:${targetSubmissionId}`;
            io.to(privateStudentRoom).emit('proctor:whisper', whisperPayload);

            // Log to invigilator room so all invigilators see proctor warnings
            io.to(teacherRoomName(s.examId)).emit('proctor:whisper:logged', whisperPayload);

            // Record in live activity audit log
            pushRoomEvent(io, s.examId, {
              type: 'whisper',
              submissionId: targetSubmissionId,
              studentName: studentName ?? 'Examinee',
              studentRegNumber: studentRegNumber ?? 'ID',
              timestamp: now.toISOString(),
              message: `🔒 Whisper to ${studentName} (${studentRegNumber}): "${rawMsg}"`,
            });

            socket.emit('proctor:whisper:ack', { id: whisperId, timestamp: now.toISOString() });
            console.info('[socket] proctor whisper dispatched:', {
              examId: s.examId,
              targetSubmissionId,
              studentName,
              teacherName,
              priority,
            });
          } catch (err: any) {
            console.error('[socket] whisper error:', err);
            socket.emit('proctor:error', { message: 'Failed to send whisper' });
          }
        },
      );

      return;
    }

    if (!s.submissionId) {
      console.error('[socket] student missing submissionId:', { userId: s.userId, examId: s.examId });
      socket.emit('exam:error', { message: 'Invalid exam session' });
      socket.disconnect();
      return;
    }

    socket.join(room);

    // Join dedicated private channel for personal proctor whispers
    const privateStudentRoom = `exam:${s.examId}:student:${s.submissionId}`;
    socket.join(privateStudentRoom);

    socket.on('exam:forensics:event', async (
      payload: unknown,
      acknowledge?: (result: { ok: boolean; eventId?: string; error?: string }) => void,
    ) => {
      const acknowledgeResult = typeof acknowledge === 'function' ? acknowledge : () => {};
      if (!payload || typeof payload !== 'object') {
        acknowledgeResult({ ok: false, error: 'Invalid forensic event.' });
        return;
      }
      const parsedEvent = forensicEventSchema.safeParse(payload);
      if (!parsedEvent.success) {
        acknowledgeResult({ ok: false, error: 'Forensic event failed validation.' });
        return;
      }
      const event = parsedEvent.data;
      const allowedTypes = new Set([
        'keystroke_milestone',
        'abnormal_paste',
        'app_switch',
        'window_blur',
        'file_attach',
        'file_upload_started',
        'clipboard_copy',
        'clipboard_cut',
        'clipboard_paste',
        'policy_violation',
        'proctor_whisper_received',
        'proctor_broadcast_received',
        'submission_completed',
      ]);
      if (!allowedTypes.has(event.type)) {
        acknowledgeResult({ ok: false, error: 'Forensic event failed validation.' });
        return;
      }

      try {
        const submission = await getSubmissionById(s.submissionId!);
        if (
          !submission ||
          submission.examId !== s.examId ||
          (submission.isFinal && event.type !== 'submission_completed')
        ) {
          acknowledgeResult({ ok: false, error: 'Submission is no longer accepting this event.' });
          return;
        }

        const metadata = event.metadata;

        const timestamp = new Date().toISOString();
        const forensicEvent = {
          id: event.id,
          type: event.type,
          timestamp,
          title: event.title.trim().slice(0, 160),
          description: event.description.trim().slice(0, 500),
          severity: event.severity,
          metadata,
        };
        await saveForensicEvents(s.submissionId!, [forensicEvent]);
        acknowledgeResult({ ok: true, eventId: event.id });

        pushRoomEvent(io, s.examId, {
          type: 'activity',
          submissionId: s.submissionId!,
          studentName: submission.studentName,
          studentRegNumber: submission.studentRegNumber,
          timestamp,
          message: `${forensicEvent.title}: ${forensicEvent.description}`,
        });
      } catch (err) {
        console.error('[socket] failed to relay forensic activity:', {
          examId: s.examId,
          submissionId: s.submissionId,
          error: err instanceof Error ? err.message : String(err),
        });
        acknowledgeResult({ ok: false, error: 'Could not save forensic event.' });
      }
    });

    // Reject any unauthorized attempt by a student to broadcast or whisper
    socket.on('proctor:broadcast', () => {
      socket.emit('exam:error', { message: 'Unauthorized action.' });
    });
    socket.on('proctor:whisper', () => {
      socket.emit('exam:error', { message: 'Unauthorized action.' });
    });

    // Start or resume timer for this exam room
    startExamTimer(io, s.examId);

    // Restore existing answers on reconnect
    getSubmissionById(s.submissionId)
      .then((sub) => {
        if (sub) {
          s.emit('exam:restored', { answers: sub.answers, isFinal: sub.isFinal });
        }
      })
      .catch(() => {});

    // Track live student presence
    getSubmissionById(s.submissionId)
      .then((submission) => {
        if (!submission) {
          console.warn('[socket] submission not found for presence tracking:', { submissionId: s.submissionId });
          return;
        }
        if (!socket.connected) return;

        const now = new Date();
        const name = submission.studentName ?? 'Unknown Student';
        const reg = submission.studentRegNumber ?? 'Unknown ID';
        const presenceMap = getPresenceMap(s.examId);
        const existing = presenceMap.get(s.submissionId!);

        if (!existing) {
          presenceMap.set(s.submissionId!, {
            submissionId: s.submissionId!,
            studentName: name,
            studentRegNumber: reg,
            firstJoinedAt: now,
            lastSeenAt: now,
            sockets: new Set([socket.id]),
          });
          pushRoomEvent(io, s.examId, {
            type: 'joined',
            submissionId: s.submissionId!,
            studentName: name,
            studentRegNumber: reg,
            timestamp: now.toISOString(),
            message: `${name} joined the exam room`,
          });
        } else {
          const wasConnected = existing.sockets.size > 0;
          existing.sockets.add(socket.id);
          existing.lastSeenAt = now;
          if (!wasConnected) {
            pushRoomEvent(io, s.examId, {
              type: 'reconnected',
              submissionId: s.submissionId!,
              studentName: name,
              studentRegNumber: reg,
              timestamp: now.toISOString(),
              message: `${name} reconnected to the exam room`,
            });
          } else {
            emitRoomState(io, s.examId);
          }
        }
      })
      .catch((err) => {
        console.error('[socket] failed to fetch submission for presence tracking:', {
          submissionId: s.submissionId,
          error: err instanceof Error ? err.message : String(err),
        });
      });

    // Auto-save event from client
    socket.on(
      'exam:autosave',
      async (payload: { answers: Record<string, string>; sebHash?: string; forensics?: any[] }) => {
        try {
          const parsedPayload = saveAnswersSchema.safeParse(payload);
          if (!parsedPayload.success) {
            s.emit('exam:error', { message: 'Autosave payload failed validation.' });
            return;
          }
          const { answers, forensics } = parsedPayload.data;
          const updated = await saveAnswers(
            s.submissionId!,
            answers,
            payload.sebHash ?? '',
            forensics,
          );
          const forensicEventIds = (forensics ?? [])
            .filter((event) => event && typeof event.id === 'string')
            .map((event) => event.id);
          s.emit('exam:autosave:ack', { savedAt: updated.updatedAt, forensicEventIds });
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : 'Save failed';
          s.emit('exam:error', { message });
        }
      },
    );

    socket.on('disconnect', () => {
      const presenceMap = getPresenceMap(s.examId);
      const presence = presenceMap.get(s.submissionId!);
      if (!presence) return;

      if (!presence.sockets.delete(socket.id)) return;

      if (presence.sockets.size === 0) {
        const now = new Date();
        presence.lastSeenAt = now;
        pushRoomEvent(io, s.examId, {
          type: 'left',
          submissionId: s.submissionId!,
          studentName: presence.studentName,
          studentRegNumber: presence.studentRegNumber,
          timestamp: now.toISOString(),
          message: `${presence.studentName} left the exam room`,
        });
      }
    });
  });
}

type TimerExam = {
  id: string;
  status: string;
  endTime: Date | string;
  windowBufferMinutes: number;
};

export function rescheduleExamRoomTimer(exam: TimerExam): void {
  clearExamTimers(exam.id);
  if (exam.status === 'active' && ioInstance) {
    startExamTimer(ioInstance, exam.id, exam);
  }
}

function startExamTimer(io: Server, examId: string, knownExam?: TimerExam): void {
  if (activeTimers.has(examId)) return;

  const generation = (timerGenerations.get(examId) ?? 0) + 1;
  timerGenerations.set(examId, generation);

  void (async () => {
    try {
      const exam = knownExam ?? await getExamById(examId);
      if (!exam || exam.status !== 'active') return;
      if (timerGenerations.get(examId) !== generation || activeTimers.has(examId)) return;

      const room = `exam:${examId}`;
      const endTime = typeof exam.endTime === 'string' ? new Date(exam.endTime) : exam.endTime;
      const bufferMs = (exam.windowBufferMinutes ?? 0) * 60 * 1000;
      const effectiveEndTime = endTime.getTime() + bufferMs;
      const emitTimerSync = () => {
        const remaining = Math.max(0, Math.floor((effectiveEndTime - Date.now()) / 1000));
        io.to(room).emit('exam:timer:sync', { remaining });
        io.to(teacherRoomName(examId)).emit('exam:timer:sync', { remaining });
        return remaining;
      };

      const interval = setInterval(() => {
        emitTimerSync();
      }, 5000);
      emitTimerSync();

      const msUntilEnd = Math.max(0, effectiveEndTime - Date.now());
      const forceSaveTimeout = setTimeout(() => {
        io.to(room).emit('exam:force-save', {
          message: 'Time is up. Saving your final answers before the exam is submitted.',
        });
        io.to(teacherRoomName(examId)).emit('exam:force-save', {
          message: 'Exam time ended. Students are saving answers before forced submission.',
        });
      }, msUntilEnd);

      const forceSubmitTimeout = setTimeout(async () => {
        let submissionFinalized = false;
        try {
          const [currentExam] = await db
            .select({
              status: exams.status,
              endTime: exams.endTime,
              windowBufferMinutes: exams.windowBufferMinutes,
            })
            .from(exams)
            .where(eq(exams.id, examId))
            .limit(1);

          if (!currentExam) throw new Error('Exam no longer exists');
          const currentDeadline = currentExam.endTime.getTime()
            + currentExam.windowBufferMinutes * 60 * 1000;
          if (Date.now() < currentDeadline) {
            if (currentExam.status === 'active') {
              rescheduleExamRoomTimer({ id: examId, ...currentExam });
            } else {
              clearInterval(interval);
              const current = activeTimers.get(examId);
              if (current?.forceSubmitTimeout === forceSubmitTimeout) activeTimers.delete(examId);
            }
            return;
          }

          const finalizedSubmissions = await forceSubmitAll(examId);
          for (const submission of finalizedSubmissions) {
            notifyStudentSubmitted(
              examId,
              submission.id,
              submission.studentName,
              submission.studentRegNumber,
              true,
              submission.submittedAt,
            );
          }
          submissionFinalized = true;
        } catch (err) {
          console.error(`[examSocket] Failed to force-submit exam ${examId}:`, err);
        }

        io.to(room).emit('exam:force-submit', {
          message: submissionFinalized
            ? 'Time is up. Your answers have been submitted automatically.'
            : 'Time is up, but the system could not confirm your submission. Your local answers have been kept. Please contact the exam supervisor before closing this page.',
        });
        io.to(teacherRoomName(examId)).emit('exam:force-submit', {
          message: submissionFinalized
            ? 'Time is up. Student submissions have been forced closed.'
            : 'Time is up, but automatic submission could not be confirmed.',
        });
        clearInterval(interval);
        const current = activeTimers.get(examId);
        if (current?.forceSubmitTimeout === forceSubmitTimeout) activeTimers.delete(examId);
      }, msUntilEnd + 2500);

      if (timerGenerations.get(examId) !== generation || activeTimers.has(examId)) {
        clearInterval(interval);
        clearTimeout(forceSaveTimeout);
        clearTimeout(forceSubmitTimeout);
        return;
      }
      activeTimers.set(examId, { interval, forceSubmitTimeout, forceSaveTimeout });
    } catch (err) {
      console.error(`[examSocket] Failed to start exam timer for ${examId}:`, err);
    }
  })();
}
