import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';

export type SubmissionStatus = 'idle' | 'active' | 'left' | 'submitted' | 'auto_submitted';

export interface SubmissionStatusMap {
  [submissionId: string]: SubmissionStatus;
}

export function useSubmissionStatus(
  examId: string | undefined,
  onJoinRequestsChanged?: () => void,
): SubmissionStatusMap {
  const [statusMap, setStatusMap] = useState<SubmissionStatusMap>({});
  const onJoinRequestsChangedRef = useRef(onJoinRequestsChanged);

  useEffect(() => {
    onJoinRequestsChangedRef.current = onJoinRequestsChanged;
  }, [onJoinRequestsChanged]);

  useEffect(() => {
    if (!examId) return;

    const socketUrl = import.meta.env.VITE_API_URL
      ? import.meta.env.VITE_API_URL.replace(/\/api$/, '')
      : window.location.origin;

    const socket: Socket = io(socketUrl, {
      path: '/api/socket.io',
      withCredentials: true,
      transports: ['websocket', 'polling'],
      auth: { watchExamId: examId },
      autoConnect: false,
    });

    socket.on('connect', () => {
      onJoinRequestsChangedRef.current?.();
    });

    socket.on('join-requests:changed', (event: { examId?: string }) => {
      if (event?.examId === examId) onJoinRequestsChangedRef.current?.();
    });

    socket.on('exam:room:event', (event) => {
      setStatusMap((prev) => ({
        ...prev,
        [event.submissionId]: event.type === 'joined' ? 'active' : 'left',
      }));
    });

    socket.on('exam:submission:status', (event: {
      submissionId: string;
      status: 'submitted' | 'auto_submitted';
    }) => {
      if (!event.submissionId || !['submitted', 'auto_submitted'].includes(event.status)) return;
      setStatusMap((prev) => ({ ...prev, [event.submissionId]: event.status }));
    });

    socket.on('exam:room:state', (state) => {
      const newMap: SubmissionStatusMap = {};
      state.participants.forEach((p: any) => {
        newMap[p.submissionId] = p.isConnected ? 'active' : 'left';
      });
      setStatusMap(newMap);
    });
    socket.connect();

    return () => {
      socket.disconnect();
    };
  }, [examId]);

  return statusMap;
}
