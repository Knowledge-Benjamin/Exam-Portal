import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';

export interface JoinRequestChangedEvent {
  examId: string;
  requestId: string;
}

export function useJoinRequestEvents(
  onChanged: (event?: JoinRequestChangedEvent) => void,
): boolean {
  const [isConnected, setIsConnected] = useState(false);
  const onChangedRef = useRef(onChanged);

  useEffect(() => {
    onChangedRef.current = onChanged;
  }, [onChanged]);

  useEffect(() => {
    const socketUrl = import.meta.env.VITE_API_URL
      ? import.meta.env.VITE_API_URL.replace(/\/api$/, '')
      : window.location.origin;
    const socket = io(socketUrl, {
      path: '/api/socket.io',
      withCredentials: true,
      transports: ['websocket', 'polling'],
      auth: { watchJoinRequests: true },
      autoConnect: false,
    });

    socket.on('connect', () => {
      setIsConnected(true);
      onChangedRef.current();
    });
    socket.on('disconnect', () => setIsConnected(false));
    socket.on('connect_error', () => setIsConnected(false));
    socket.on('join-requests:changed', (event: JoinRequestChangedEvent) => {
      if (event && typeof event.examId === 'string' && typeof event.requestId === 'string') {
        onChangedRef.current(event);
      }
    });
    socket.connect();

    return () => {
      socket.disconnect();
    };
  }, []);

  return isConnected;
}
