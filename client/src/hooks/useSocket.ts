import { useEffect, useState, useRef, useCallback } from 'react';
import { io, Socket } from 'socket.io-client';
import axios from 'axios';
import { AUTOSAVE_INTERVAL_MS } from '../utils/constants';
import { playBroadcastChime, playWhisperChime } from '../utils/audioChime';

export interface ProctorNotice {
  id: string;
  type: 'broadcast' | 'whisper';
  senderName: string;
  studentName?: string;
  studentRegNumber?: string;
  message: string;
  priority: 'normal' | 'urgent';
  timestamp: string;
}

export interface UseSocketOptions {
  getForensics?: () => any[];
  onForensicsSynced?: (eventIds: string[]) => void;
  onConnectionStateChange?: (connected: boolean, disconnectReason?: string) => void;
  onRestored?: (answers: Record<string, string>) => void;
}

interface UseSocketResult {
  socket: Socket | null;
  isConnected: boolean;
  remainingSeconds: number | null;
  lastSaved: string | null;
  forceSubmitMsg: string | null;
  activeNotice: ProctorNotice | null;
  noticesHistory: ProctorNotice[];
  dismissNotice: () => void;
  setActiveNotice: (notice: ProctorNotice | null) => void;
  triggerSave: (answers: Record<string, string>) => void;
}

export function useSocket(
  examId: string,
  initialAnswers: Record<string, string>,
  examToken?: string,
  options?: UseSocketOptions,
): UseSocketResult {
  const [socket, setSocket] = useState<Socket | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);
  const [lastSaved, setLastSaved] = useState<string | null>(null);
  const [forceSubmitMsg, setForceSubmitMsg] = useState<string | null>(null);
  const [activeNotice, setActiveNotice] = useState<ProctorNotice | null>(null);
  const [noticesHistory, setNoticesHistory] = useState<ProctorNotice[]>([]);
  
  const answersRef = useRef(initialAnswers);
  const savedAnswersRef = useRef(initialAnswers); // To track dirty state
  const optionsRef = useRef(options);

  useEffect(() => {
    optionsRef.current = options;
  }, [options]);

  const dismissNotice = useCallback(() => {
    setActiveNotice(null);
  }, []);

  // Update ref when component state changes
  useEffect(() => {
    answersRef.current = initialAnswers;
  }, [initialAnswers]);

  // Fallback REST auto-save when WebSocket is unavailable or disconnected
  const saveViaRest = useCallback(async (answers: Record<string, string>) => {
    try {
      const forensics = optionsRef.current?.getForensics?.();
      const res = await axios.put('/seb/submission/save', { answers, forensics }, {
        withCredentials: true,
        headers: examToken ? { Authorization: `Bearer ${examToken}`, 'x-exam-token': examToken } : {},
      });
      if (res.data?.savedAt) {
        setLastSaved(res.data.savedAt);
        savedAnswersRef.current = answers;
      }
      if (Array.isArray(res.data?.forensicEventIds)) {
        optionsRef.current?.onForensicsSynced?.(res.data.forensicEventIds);
      }
    } catch (err: any) {
      console.warn('[autosave] REST fallback error:', err.message);
    }
  }, [examToken]);

  // Smooth local countdown ticker every second so the timer never freezes on network disconnect
  useEffect(() => {
    if (remainingSeconds === null || remainingSeconds <= 0) return;
    const ticker = setInterval(() => {
      setRemainingSeconds((prev) => (prev !== null && prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(ticker);
  }, [remainingSeconds !== null]);

  const triggerSave = useCallback((answers: Record<string, string>) => {
    const current = JSON.stringify(answers);
    const saved = JSON.stringify(savedAnswersRef.current);
    const forensics = optionsRef.current?.getForensics?.();
    if (current === saved && !forensics?.length) return;

    if (socket && isConnected) {
      socket.emit('exam:autosave', { answers, forensics });
      if (current !== saved) savedAnswersRef.current = answers;
    } else {
      saveViaRest(answers);
    }
  }, [socket, isConnected, saveViaRest]);

  useEffect(() => {
    // Socket.io automatically includes credentials (cookies) due to withCredentials: true
    const socketUrl = import.meta.env.VITE_API_URL 
      ? import.meta.env.VITE_API_URL.replace(/\/api$/, '') 
      : window.location.origin;

    console.info('[socket-client] connecting to:', socketUrl, { path: '/api/socket.io', hasToken: !!examToken });

    const s = io(socketUrl, {
      path: '/api/socket.io',
      withCredentials: true,
      transports: ['websocket', 'polling'],
      auth: examToken ? { examToken } : undefined,
    });

    s.on('connect', () => {
      console.info('[socket-client] connected successfully');
      setIsConnected(true);
      optionsRef.current?.onConnectionStateChange?.(true);

      // Flush any dirty answers immediately on connection/reconnection
      const current = JSON.stringify(answersRef.current);
      const saved = JSON.stringify(savedAnswersRef.current);
      const forensics = optionsRef.current?.getForensics?.();
      if (current !== saved || forensics?.length) {
        s.emit('exam:autosave', { answers: answersRef.current, forensics });
        if (current !== saved) savedAnswersRef.current = answersRef.current;
      }
    });

    s.on('disconnect', (reason) => {
      console.info('[socket-client] disconnected — falling back to REST autosave');
      setIsConnected(false);
      optionsRef.current?.onConnectionStateChange?.(false, reason);
    });

    s.on('exam:timer:sync', (payload: { remaining: number }) => {
      setRemainingSeconds(payload.remaining);
    });

    s.on('exam:autosave:ack', (payload: { savedAt: string; forensicEventIds?: string[] }) => {
      setLastSaved(payload.savedAt);
      if (payload.forensicEventIds) {
        optionsRef.current?.onForensicsSynced?.(payload.forensicEventIds);
      }
    });

    s.on('exam:error', (payload: { message?: string }) => {
      console.warn('[autosave] server rejected the save:', payload?.message || 'Unknown save error');
    });

    s.on('exam:restored', (payload: { answers: Record<string, string>; isFinal?: boolean }) => {
      console.info('[socket-client] exam:restored event received from server');
      if (optionsRef.current?.onRestored && payload?.answers) {
        optionsRef.current.onRestored(payload.answers);
      }
    });

    s.on('exam:force-save', (_payload: { message: string }) => {
      const answerState = answersRef.current;
      const forensics = optionsRef.current?.getForensics?.();
      if (s.connected) {
        s.emit('exam:autosave', { answers: answerState, forensics });
      } else {
        saveViaRest(answerState);
      }
    });

    s.on('exam:force-submit', (payload: { message: string }) => {
      setForceSubmitMsg(payload.message);
    });

    s.on('proctor:announcement', (payload: ProctorNotice) => {
      console.info('[socket-client] proctor announcement received:', payload);
      setActiveNotice(payload);
      setNoticesHistory((prev) => [payload, ...prev.filter((p) => p.id !== payload.id)]);
      playBroadcastChime();
    });

    s.on('proctor:whisper', (payload: ProctorNotice) => {
      console.info('[socket-client] proctor whisper received:', payload);
      setActiveNotice(payload);
      setNoticesHistory((prev) => [payload, ...prev.filter((p) => p.id !== payload.id)]);
      playWhisperChime();
    });

    s.on('connect_error', (err) => {
      console.warn('[socket-client] connection error, relying on REST:', err.message);
      setIsConnected(false);
    });

    s.on('error', (err) => {
      console.error('[socket-client] socket error:', err);
    });

    setSocket(s);

    // Setup auto-save interval with dual-transport resilience (WebSocket + REST fallback)
    const interval = setInterval(() => {
      const answers = answersRef.current;
      const currentStr = JSON.stringify(answers);
      const savedStr = JSON.stringify(savedAnswersRef.current);
      const forensics = optionsRef.current?.getForensics?.();
      if (currentStr !== savedStr || forensics?.length) {
        if (s.connected) {
          s.emit('exam:autosave', { answers, forensics });
          if (currentStr !== savedStr) savedAnswersRef.current = answers;
        } else {
          saveViaRest(answers);
        }
      }
    }, AUTOSAVE_INTERVAL_MS);

    return () => {
      clearInterval(interval);
      s.disconnect();
    };
  }, [examId, examToken, saveViaRest]);

  return {
    socket,
    isConnected,
    remainingSeconds,
    lastSaved,
    forceSubmitMsg,
    activeNotice,
    noticesHistory,
    dismissNotice,
    setActiveNotice,
    triggerSave,
  };
}
