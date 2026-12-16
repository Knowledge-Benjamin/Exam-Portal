import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useLocation } from 'react-router-dom';
import axios from 'axios';
import type { Exam, Question, Submission } from '../../types';
import { useSocket } from '../../hooks/useSocket';
import { useAntiCheat, type ClipboardActivity } from '../../hooks/useAntiCheat';
import { ExamEditor } from '../../components/editor/ExamEditor';
import { QuestionAnswer } from '../../components/editor/QuestionAnswer';
import { formatCountdown } from '../../utils/formatters';
import { IconAlert, IconCheck, IconCode, IconLock, IconUpload, IconX } from '../../components/ui/Icons';
import { ProctorRibbon, ProctorRibbonBadge } from '../../components/exam/ProctorRibbon';
import { ForensicsTracker, mergeRecoveredAnswers, countWords, type ForensicEvent } from '../../utils/forensicsTracker';

type Answers = Record<string, string>;

/** Clamp a number between min and max */
function clamp(val: number, min: number, max: number) {
  return Math.min(Math.max(val, min), max);
}

export function ExamRoom() {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const examToken = (location.state as any)?.examToken ||
    (id ? sessionStorage.getItem(`exam_token_${id}`) : null) ||
    sessionStorage.getItem('current_exam_token') ||
    (id ? localStorage.getItem(`exam_token_${id}`) : null) ||
    localStorage.getItem('current_exam_token') ||
    '';

  const authHeaders = examToken
    ? { Authorization: `Bearer ${examToken}`, 'x-exam-token': examToken }
    : {};

  // Dual-persist token across sessionStorage and localStorage so browser/SEB relaunches never lose auth
  useEffect(() => {
    if (examToken && id) {
      try {
        sessionStorage.setItem(`exam_token_${id}`, examToken);
        sessionStorage.setItem('current_exam_token', examToken);
        localStorage.setItem(`exam_token_${id}`, examToken);
        localStorage.setItem('current_exam_token', examToken);
      } catch {}
    }
  }, [examToken, id]);

  const [exam, setExam] = useState<Exam | null>(null);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [submission, setSubmission] = useState<Submission | null>(null);
  const [answers, setAnswers] = useState<Answers>({});
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [violationMsg, setViolationMsg] = useState('');
  const [activeQuestionId, setActiveQuestionId] = useState<string | null>(null);
  const [pdfBlob, setPdfBlob] = useState<Blob | null>(null);
  const [isPdfLoading, setIsPdfLoading] = useState(false);
  const [pdfError, setPdfError] = useState<{ message: string; details?: string } | null>(null);
  const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [isUploadingFile, setIsUploadingFile] = useState(false);
  const [fileUploadError, setFileUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);
  const [agentPairing, setAgentPairing] = useState<{ code: string; apiBaseUrl: string; expiresAt: string } | null>(null);
  const [isRequestingAgentPairing, setIsRequestingAgentPairing] = useState(false);
  const [agentPairingError, setAgentPairingError] = useState('');

  // ── Split-pane resize state ──────────────────────────────────────────────
  const [splitPct, setSplitPct] = useState(50); // percentage for left pane
  const activePointerId = useRef<number | null>(null);
  const splitContainerRef = useRef<HTMLElement>(null);
  const leftPaneWidth = `calc(${splitPct}% - ${splitPct * 0.06}px)`;

  const onDividerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    activePointerId.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  const onDividerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerId.current !== e.pointerId || !splitContainerRef.current) return;
    const rect = splitContainerRef.current.getBoundingClientRect();
    const dividerWidth = e.currentTarget.getBoundingClientRect().width;
    const availableWidth = rect.width - dividerWidth;
    const minPaneWidth = Math.min(280, availableWidth / 3);
    const leftWidth = clamp(
      e.clientX - rect.left,
      minPaneWidth,
      availableWidth - minPaneWidth,
    );
    setSplitPct((leftWidth / availableWidth) * 100);
  };

  const onDividerPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerId.current !== e.pointerId) return;
    activePointerId.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  };

  useEffect(() => () => {
    if (activePointerId.current !== null) {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    }
  }, []);

  const examActive = !isLoading && !!exam && !submission?.isFinal;
  const hasPermittedApps = Boolean(
    exam?.sebSettings?.permittedProcesses && exam.sebSettings.permittedProcesses.length > 0
  );
  const allowExternalApps = hasPermittedApps;
  const windowsPermittedApps = exam?.sebSettings?.permittedProcesses?.filter(
    (process) => process.os === undefined || process.os === 1,
  ) ?? [];
  const attachedFiles = submission?.submissionFiles ?? (
    submission?.submissionFileId && submission.submissionFileName
      ? [{
        id: 'legacy',
        fileName: submission.submissionFileName,
        fileType: submission.submissionFileType || 'application/octet-stream',
        fileSize: submission.submissionFileSize || 0,
        createdAt: '',
      }]
      : []
  );

  const trackerRef = useRef<ForensicsTracker | null>(null);
  if (!trackerRef.current && id) {
    trackerRef.current = new ForensicsTracker(id, 'session');
  }
  const [connectionNotice, setConnectionNotice] = useState<'offline' | 'restored' | null>(null);
  const hasConnectedRef = useRef(false);
  const hadConnectionLossRef = useRef(false);

  const handleConnectionStateChange = useCallback((connected: boolean, disconnectReason?: string) => {
    if (!connected) {
      if (disconnectReason === 'io client disconnect') return;
      if (hasConnectedRef.current) {
        hadConnectionLossRef.current = true;
        setConnectionNotice('offline');
      }
      return;
    }

    if (hasConnectedRef.current && hadConnectionLossRef.current) {
      hadConnectionLossRef.current = false;
      setConnectionNotice('restored');
    }
    hasConnectedRef.current = true;
  }, []);

  useEffect(() => {
    if (connectionNotice !== 'restored') return;
    const timer = window.setTimeout(() => setConnectionNotice(null), 7000);
    return () => window.clearTimeout(timer);
  }, [connectionNotice]);

  // Robust answer reconciliation when socket reconnects with server
  const handleRestored = useCallback((serverAnswers: Record<string, string>) => {
    setAnswers((prev) => {
      const merged = mergeRecoveredAnswers(serverAnswers, prev);
      try {
        localStorage.setItem(`exam_draft_answers_${id}`, JSON.stringify(merged));
      } catch {}
      return merged;
    });
  }, [id]);

  const {
    socket,
    isConnected,
    remainingSeconds,
    lastSaved,
    forceSubmitMsg,
    activeNotice,
    noticesHistory,
    dismissNotice,
    setActiveNotice,
  } = useSocket(id!, answers, examToken, {
    getForensics: () => trackerRef.current?.getEvents() || [],
    onForensicsSynced: (eventIds) => trackerRef.current?.acknowledgeEvents(eventIds),
    onConnectionStateChange: handleConnectionStateChange,
    onRestored: handleRestored,
  });

  const logForensicEvent = useCallback((event: ForensicEvent | null | undefined) => {
    if (!event || !socket?.connected) return;
    socket.emit(
      'exam:forensics:event',
      event,
      (ack: { ok: boolean; eventId?: string; error?: string }) => {
        if (ack.ok && ack.eventId) {
          trackerRef.current?.acknowledgeEvents([ack.eventId]);
        } else {
          console.error('[forensics] server did not persist event:', ack.error || event.id);
        }
      },
    );
  }, [socket]);

  const handleClipboardActivity = useCallback((activity: ClipboardActivity) => {
    logForensicEvent(trackerRef.current?.logClipboardActivity(activity.type, activity));
  }, [logForensicEvent]);

  const handleAntiCheatViolation = useCallback((type: string) => {
    const messages: Record<string, string> = {
      tab_switch: 'Tab switch detected and recorded.',
      window_blur: 'Please stay in the exam window.',
      copy: 'Copying is disabled.',
      cut: 'Cutting is disabled.',
      paste: 'Pasting is disabled.',
      devtools: 'Developer tools are disabled.',
      print: 'Printing is disabled.',
      fullscreen_exit: 'Please remain in fullscreen mode.',
    };
    const message = messages[type] ?? 'Prohibited action detected.';
    setViolationMsg(message);
    setTimeout(() => setViolationMsg(''), 4000);

    logForensicEvent(trackerRef.current?.recordEvent(
      'policy_violation',
      message,
      `Exam security policy event detected: ${type}.`,
      type === 'devtools' || type === 'print' ? 'critical' : 'warning',
    ));
  }, [logForensicEvent]);

  const requestAgentPairing = async () => {
    setIsRequestingAgentPairing(true);
    setAgentPairingError('');
    try {
      const { data } = await axios.post(
        '/seb/forensics/agent-ticket',
        {},
        { withCredentials: true, headers: authHeaders },
      );
      setAgentPairing({
        code: data.code,
        apiBaseUrl: data.apiBaseUrl,
        expiresAt: data.expiresAt,
      });
    } catch (err: any) {
      setAgentPairingError(err.response?.data?.error || 'Could not create a Windows monitor pairing code.');
    } finally {
      setIsRequestingAgentPairing(false);
    }
  };

  const { tabSwitchCount } = useAntiCheat(examActive, {
    allowExternalApps,
    onViolation: handleAntiCheatViolation,
    onClipboardActivity: handleClipboardActivity,
  });

  const answersRef = useRef<Answers>({});
  useEffect(() => {
    answersRef.current = answers;
  }, [answers]);

  useEffect(() => { fetchExamData(); }, [id]);

  useEffect(() => {
    if (forceSubmitMsg) void fetchExamData();
  }, [forceSubmitMsg]);

  useEffect(() => {
    if (exam?.pdfPath) {
      fetchPdfBlob();
    }
  }, [exam?.id, exam?.pdfPath]);

  useEffect(() => {
    if (pdfBlob) {
      const url = URL.createObjectURL(pdfBlob);
      setPdfBlobUrl(url);
      return () => URL.revokeObjectURL(url);
    }
  }, [pdfBlob]);

  useEffect(() => {
    if (forceSubmitMsg) {
      axios.get('/seb/submission', { withCredentials: true, headers: authHeaders })
        .then((res) => {
          if (!res.data.submission?.isFinal) {
            alert(`${forceSubmitMsg}\n\nDo not close this page until you have spoken with the exam supervisor.`);
            return;
          }
          if (id) {
            try {
              localStorage.removeItem(`exam_draft_answers_${id}`);
            } catch {}
          }
          setSubmission(res.data.submission);
        })
        .catch(() => {
          alert(`${forceSubmitMsg}\n\nWe could not verify the saved submission. Your local answers have been kept; please contact the exam supervisor before closing this page.`);
        });
    }
  }, [forceSubmitMsg, id]);

  const fetchPdfBlob = async () => {
    if (!id) return;
    setIsPdfLoading(true);
    setPdfError(null);
    try {
      let response;
      try {
        response = await axios.get(`/seb/exam/${id}/pdf-blob`, {
          responseType: 'blob',
          withCredentials: true,
          headers: authHeaders,
        });
      } catch (sebErr: any) {
        // Fallback to /api/exams/:id/pdf/download
        response = await axios.get(`/api/exams/${id}/pdf/download`, {
          responseType: 'blob',
          withCredentials: true,
          headers: authHeaders,
        });
      }

      const contentType = String(response.headers['content-type'] || '');
      if (contentType && !contentType.includes('application/pdf')) {
        const text = await (response.data as Blob).text();
        let errorData: any = {};
        try { errorData = JSON.parse(text); } catch {}
        setPdfError({
          message: errorData.error || 'Server did not return a valid PDF.',
          details: errorData.details || text.substring(0, 300),
        });
        return;
      }

      setPdfBlob(response.data);
    } catch (err: any) {
      let errMsg = 'Failed to load question paper PDF.';
      let details: string | undefined;

      if (err.response?.data instanceof Blob) {
        try {
          const text = await err.response.data.text();
          const parsed = JSON.parse(text);
          errMsg = parsed.error || errMsg;
          details = parsed.details;
        } catch {}
      } else {
        errMsg = err.response?.data?.error || err.message || errMsg;
        details = err.response?.data?.details;
      }

      setPdfError({ message: errMsg, details });
    } finally {
      setIsPdfLoading(false);
    }
  };

  const fetchExamData = async () => {
    try {
      const [examRes, questionsRes, subRes] = await Promise.all([
        axios.get(`/seb/exam/${id}`, { withCredentials: true, headers: authHeaders }),
        axios.get(`/seb/exam/${id}/questions`, { withCredentials: true, headers: authHeaders }),
        axios.get('/seb/submission', { withCredentials: true, headers: authHeaders }),
      ]);

      setExam(examRes.data.exam);
      setQuestions(questionsRes.data.questions);

      const sub = subRes.data.submission;
      setSubmission(sub);

      let localDraft: Answers = {};
      try {
        const cached = localStorage.getItem(`exam_draft_answers_${id}`);
        if (cached) {
          localDraft = JSON.parse(cached);
        }
      } catch {}

      const serverAnswers = sub?.answers || {};
      const mergedAnswers = mergeRecoveredAnswers(serverAnswers, localDraft);
      setAnswers(mergedAnswers);
      try {
        localStorage.setItem(`exam_draft_answers_${id}`, JSON.stringify(mergedAnswers));
      } catch {}

      // Re-initialize forensic tracker with verified student identity & log entry
      if (sub?.id) {
        trackerRef.current = new ForensicsTracker(id!, sub.id);
        if (sub.isFinal) trackerRef.current.clearPersistedEvents();
      }

      if (questionsRes.data.questions?.length > 0) {
        setActiveQuestionId(questionsRes.data.questions[0].id);
      }
    } catch (err: any) {
      setError(err.response?.data?.error || 'Failed to load exam session.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleAnswerChange = useCallback((questionId: string, val: string, inputType?: string) => {
    setAnswers((prev) => {
      const next = { ...prev, [questionId]: val };
      try {
        localStorage.setItem(`exam_draft_answers_${id}`, JSON.stringify(next));
      } catch {}
      return next;
    });

    const qIdx = questions.findIndex((q) => q.id === questionId);
    const label = qIdx >= 0 ? `Question ${qIdx + 1}` : 'Question';
    logForensicEvent(trackerRef.current?.analyzeTextChange(questionId, val, label, inputType));
  }, [id, questions, logForensicEvent]);

  const handleFreeformChange = useCallback((html: string, inputType?: string) => {
    setAnswers((prev) => {
      const next = { ...prev, freeform: html };
      try {
        localStorage.setItem(`exam_draft_answers_${id}`, JSON.stringify(next));
      } catch {}
      return next;
    });

    logForensicEvent(trackerRef.current?.analyzeTextChange('freeform', html, 'Essay Answer', inputType));
  }, [id, logForensicEvent]);

  const handleFinalSubmit = async () => {
    if (isUploadingFile || selectedFiles.length > 0) {
      alert(
        isUploadingFile
          ? 'Your answer file is still uploading. Please wait for the upload to finish before submitting.'
          : 'You selected files that have not been uploaded. Upload them or remove them before submitting.',
      );
      return;
    }

    if (exam?.allowFileUpload && fileUploadError && attachedFiles.length === 0) {
      alert('Your file upload is invalid or failed. Please resolve the file error before submitting.');
      return;
    }

    const unansweredCount = exam?.questionSource === 'pdf'
      ? (countWords(answers.freeform || '') > 0 ? 0 : 1)
      : questions.filter((question) => countWords(answers[question.id] || '') === 0).length;
    const unansweredWarning = unansweredCount > 0
      ? `\n\n${unansweredCount} ${unansweredCount === 1 ? 'answer is' : 'answers are'} blank.`
      : '';
    if (!window.confirm(
      `Submit your examination paper? Once submitted, no further changes can be made.${unansweredWarning}\n\nChoose OK only if you are ready to submit.`,
    )) {
      return;
    }

    setIsSubmitting(true);
    try {
      const totalWords = Object.values(answers).reduce((acc, curr) => acc + countWords(curr), 0);
      logForensicEvent(trackerRef.current?.logSubmissionConfirmed(
        totalWords,
        attachedFiles.map((file) => file.fileName).join(', ') || undefined,
      ));
      const currentForensics = trackerRef.current?.getEvents() || [];

      const { data } = await axios.post(
        '/seb/submission/submit',
        { answers, forensics: currentForensics },
        { withCredentials: true, headers: authHeaders }
      );
      if (!data.submission?.isFinal) {
        throw new Error('The server did not confirm the submission. Please contact the exam supervisor before closing Safe Exam Browser.');
      }

      if (id) {
        try {
          localStorage.removeItem(`exam_draft_answers_${id}`);
        } catch {}
      }
      setSubmission(data.submission);
      trackerRef.current?.clearPersistedEvents();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to submit exam.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;

    const blockedExtensions = new Set([
      '.exe', '.bat', '.cmd', '.sh', '.msi', '.vbs', '.js', '.jar', '.com', '.scr',
      '.pif', '.application', '.gadget', '.hta', '.cpl', '.msc', '.msp', '.reg',
      '.ps1', '.psm1', '.psd1', '.ws', '.wsf', '.vb', '.vbe', '.vbe', '.dll',
      '.sys', '.drv', '.ocx', '.vbe', '.jse', '.wsh', '.msp', '.mst', '.apk',
      '.class', '.appx', '.msix', '.bash', '.zsh', '.ksh', '.fish', '.so',
      '.dylib', '.elf', '.pyc', '.pyw',
    ]);
    const blockedFile = files.find((file) =>
      blockedExtensions.has(file.name.slice(file.name.lastIndexOf('.')).toLowerCase()),
    );
    if (blockedFile) {
      setFileUploadError(`${blockedFile.name}: executable and script files are blocked for security.`);
      return;
    }

    const oversizedFile = files.find((file) => file.size > 10 * 1024 * 1024);
    if (oversizedFile) {
      setFileUploadError(`${oversizedFile.name} exceeds the 10 MB per-file limit.`);
      return;
    }

    if (attachedFiles.length + selectedFiles.length + files.length > 10) {
      setFileUploadError('A maximum of 10 files may be attached to one submission.');
      return;
    }

    setSelectedFiles((current) => [...current, ...files]);
    setFileUploadError(null);
  };

  const handleFileUpload = async () => {
    if (selectedFiles.length === 0) return;

    setIsUploadingFile(true);
    setFileUploadError(null);
    setUploadSuccess(null);

    let uploadedCount = 0;
    for (const file of selectedFiles) {
      const formData = new FormData();
      formData.append('file', file);
      logForensicEvent(trackerRef.current?.logFileUploadStarted(file.name, file.size));

      try {
        const response = await axios.post('/seb/submission/upload', formData, {
          headers: { 'Content-Type': 'multipart/form-data', ...authHeaders },
          withCredentials: true,
        });
        const attachment = response.data.attachment;
        if (!attachment?.id || !attachment.fileName) {
          throw new Error('The server did not confirm the uploaded file.');
        }

        setSubmission(response.data.submission);
        setSelectedFiles((current) => current.filter((pending) => pending !== file));
        setUploadSuccess(`Uploaded ${file.name}`);
        uploadedCount += 1;
      } catch (err: any) {
        const message = err.response?.data?.error || err.message || 'Failed to upload file.';
        setFileUploadError(
          uploadedCount > 0
            ? `Uploaded ${uploadedCount} file(s). ${file.name} failed: ${message}`
            : `${file.name}: ${message}`,
        );
        break;
      }
    }

    setIsUploadingFile(false);
  };

  // Track permitted application switches or window blurs
  const blurStartTimeRef = useRef<number | null>(null);
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (!examActive) return;

      const permittedApps = exam?.sebSettings?.permittedProcesses || [];
      const permittedAppNames = permittedApps
        .map((process) => process.title || process.executable)
        .filter(Boolean);
      const appLabel = permittedAppNames.length > 0
        ? permittedAppNames.join(', ')
        : 'permitted application';

      if (document.hidden) {
        blurStartTimeRef.current = Date.now();
        logForensicEvent(trackerRef.current?.logAppSwitch(appLabel, hasPermittedApps));
      } else {
        if (blurStartTimeRef.current) {
          const duration = Math.round((Date.now() - blurStartTimeRef.current) / 1000);
          blurStartTimeRef.current = null;
          if (hasPermittedApps && duration >= 2) {
            logForensicEvent(trackerRef.current?.logAppReturn(duration, appLabel));
          }
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [examActive, allowExternalApps, exam, hasPermittedApps, logForensicEvent]);

  // Log proctor broadcasts and whispers in student forensics stream
  const lastLoggedNoticeRef = useRef<string | null>(null);
  useEffect(() => {
    if (activeNotice && activeNotice.id !== lastLoggedNoticeRef.current) {
      lastLoggedNoticeRef.current = activeNotice.id;
      if (activeNotice.type === 'whisper') {
        logForensicEvent(trackerRef.current?.logWhisperReceived(activeNotice.senderName, activeNotice.message));
      } else {
        logForensicEvent(trackerRef.current?.logBroadcastReceived(activeNotice.senderName, activeNotice.message));
      }
    }
  }, [activeNotice, logForensicEvent]);

  // BeforeUnload guard to protect active examinees from accidental close/reload
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (examActive) {
        try {
          localStorage.setItem(`exam_draft_answers_${id}`, JSON.stringify(answersRef.current));
        } catch {}
        e.preventDefault();
        e.returnValue = '';
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [examActive, id]);

  if (isLoading) {
    return (
      <div className="exam-room-shell" style={{ display: 'grid', placeItems: 'center' }}>
        <div style={{ textAlign: 'center' }}>
          <div className="spinner" style={{ margin: '0 auto 1rem' }} />
          <p style={{ color: 'var(--color-navy)', fontWeight: 600 }}>Loading secure exam session...</p>
        </div>
      </div>
    );
  }

  if (error || submission?.isFinal) {
    const submitted = Boolean(submission?.isFinal);
    return (
      <div className="exam-room-shell" style={{ display: 'grid', placeItems: 'center', padding: '2rem' }}>
        <div className="card" style={{ maxWidth: '28rem', width: '100%', textAlign: 'center', padding: '2.5rem' }}>
          <div style={{ width: '3.25rem', height: '3.25rem', borderRadius: '50%', background: submitted ? 'var(--color-success-bg)' : 'var(--color-danger-bg)', border: `1px solid ${submitted ? 'var(--color-success-border)' : 'var(--color-danger-border)'}`, display: 'grid', placeItems: 'center', margin: '0 auto 1rem', color: submitted ? 'var(--color-success)' : 'var(--color-danger)' }}>
            {submitted ? (
              <svg width="22" height="22" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>
            ) : (
              <svg width="22" height="22" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><circle cx="12" cy="12" r="9" /><path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4m0 4h.01" /></svg>
            )}
          </div>
          <h2 style={{ color: 'var(--color-navy)', fontSize: '1.25rem', margin: 0, fontWeight: 700 }}>
            {submitted ? 'Submission Received' : 'Access Restricted'}
          </h2>
          <p style={{ color: 'var(--color-text-muted)', fontSize: '0.9rem', marginTop: '0.5rem', lineHeight: 1.5 }}>
            {submitted
              ? 'Your exam has been submitted successfully. You may now close Safe Exam Browser.'
              : error}
          </p>
          {submitted && submission?.submittedAt && (
            <p style={{ color: 'var(--color-text-muted)', fontSize: '0.8rem', marginTop: '0.75rem' }}>
              Submitted at {new Date(submission.submittedAt).toLocaleString()}
            </p>
          )}
        </div>
      </div>
    );
  }

  if (!exam) return null;

  const isPdf = exam.questionSource === 'pdf';
  const answeredCount = Object.values(answers).filter(Boolean).length;
  const totalQuestions = isPdf ? 1 : questions.length;
  const progress = isPdf
    ? (answers.freeform && answers.freeform !== '<p></p>' ? 100 : 0)
    : Math.round((answeredCount / Math.max(totalQuestions, 1)) * 100);

  return (
    <div className="exam-room-shell">
      {/* Proctor Live Whisper & Broadcast Ribbon */}
      <ProctorRibbon
        activeNotice={activeNotice}
        noticesHistory={noticesHistory}
        onDismissActive={dismissNotice}
        onSelectNotice={setActiveNotice}
      />

      {connectionNotice && (
        <div
          className={`proctor-banner-wrap exam-connection-banner exam-connection-banner--${connectionNotice}`}
          role={connectionNotice === 'offline' ? 'alert' : 'status'}
          aria-live={connectionNotice === 'offline' ? 'assertive' : 'polite'}
        >
          <div className="proctor-banner-inner">
            <div className="proctor-banner-top">
              <div className="proctor-banner-tag">
                {connectionNotice === 'offline' ? <IconAlert size={14} /> : <IconCheck size={14} />}
                <span>{connectionNotice === 'offline' ? 'Connection interrupted' : 'Connection restored'}</span>
              </div>
              {connectionNotice === 'restored' && (
                <button
                  type="button"
                  className="proctor-banner-close"
                  onClick={() => setConnectionNotice(null)}
                  aria-label="Dismiss connection restored notice"
                >
                  <IconX size={15} />
                </button>
              )}
            </div>
            <p className="proctor-banner-text">
              {connectionNotice === 'offline'
                ? 'Connection to the exam server was lost. Keep the exam open; autosave will retry when the connection returns.'
                : 'Your client is back online and connected to the exam server.'}
            </p>
          </div>
        </div>
      )}

      {/* Violation Alert Banner */}
      {violationMsg && (
        <div className="exam-room-violation-banner">
          {violationMsg}
          {tabSwitchCount > 0 && (
            <span style={{ opacity: 0.8, fontSize: '0.75rem', fontWeight: 400, marginLeft: '0.5rem' }}>
              ({tabSwitchCount} violation{tabSwitchCount !== 1 ? 's' : ''})
            </span>
          )}
        </div>
      )}

      {/* Top Header Bar */}
      <header className="exam-room-header">
        <div className="exam-room-brand">
          <img
            src="/logo_asset.png"
            alt="Multitech"
            style={{ width: '36px', height: '36px', objectFit: 'contain' }}
          />
          <div>
            <h1 className="exam-room-title">{exam.title}</h1>
            <div className="exam-room-meta">
              {submission?.studentName && (
                <span style={{ fontWeight: 600, color: 'var(--color-navy)' }}>
                  {submission.studentName} ({submission.studentRegNumber})
                </span>
              )}
              <span className="status-dot" />
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', color: isConnected ? 'var(--color-success)' : 'var(--color-warning)' }}>
                <span className="status-dot" style={{ backgroundColor: isConnected ? 'var(--color-success)' : 'var(--color-warning)' }} />
                {isConnected ? 'Autosaved' : 'Offline Mode'}
              </span>
              {lastSaved && (
                <>
                  <span className="status-dot" />
                  <span>Last saved {new Date(lastSaved).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="exam-room-header-right">
          {!isPdf && (
            <div className="exam-room-progress">
              <span style={{ fontSize: '0.65rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--color-text-muted)' }}>Progress</span>
              <div className="exam-room-meter">
                <div className="exam-room-meter-bar">
                  <div className="exam-room-meter-fill" style={{ width: `${progress}%` }} />
                </div>
                <span style={{ color: 'var(--color-blue)', fontWeight: 700, fontSize: '0.75rem' }}>{progress}%</span>
              </div>
            </div>
          )}

          {/* Pinned Proctor Notices Badge */}
          {noticesHistory.length > 0 && (
            <ProctorRibbonBadge
              count={noticesHistory.length}
              hasUnreadWhisper={noticesHistory.some((n) => n.type === 'whisper')}
              onClick={() => {
                if (activeNotice) {
                  dismissNotice();
                } else if (noticesHistory.length > 0) {
                  setActiveNotice(noticesHistory[0]);
                }
              }}
            />
          )}

          {/* Timer */}
          <div className="exam-room-timer">
            <span className="exam-room-timer-label">Time Remaining</span>
            <span className={remainingSeconds !== null && remainingSeconds < 300 ? 'exam-room-timer-value exam-room-timer-value--danger' : 'exam-room-timer-value'}>
              {remainingSeconds !== null ? formatCountdown(remainingSeconds) : '--:--:--'}
            </span>
          </div>

          <button
            type="button"
            onClick={handleFinalSubmit}
            disabled={isSubmitting}
            className="button button--primary"
            style={{ padding: '0.65rem 1.4rem' }}
          >
            {isSubmitting ? 'Submitting...' : 'Submit Exam'}
          </button>
        </div>
      </header>

      {/* Permitted Apps & Solution File Ribbon */}
      {(hasPermittedApps || exam?.allowFileUpload) && (
        <div className="exam-room-ribbon">
          {/* Left: Permitted Apps or Security Status */}
          <div className="exam-room-ribbon-left">
            {hasPermittedApps && exam?.sebSettings?.permittedProcesses ? (
              <>
                <span style={{ fontSize: '0.7rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--color-primary)', whiteSpace: 'nowrap' }}>
                  Permitted Applications
                </span>
                {exam.sebSettings.permittedProcesses.map((proc: any, i: number) => (
                  <span key={i} className="exam-app-chip">
                    <IconCode size={12} style={{ color: 'var(--color-primary)' }} />
                    <span>{proc.title || proc.executable}</span>
                  </span>
                ))}
                {windowsPermittedApps.length > 0 && (
                  <button
                    type="button"
                    onClick={requestAgentPairing}
                    disabled={!examActive || isRequestingAgentPairing}
                    className="button button--outline"
                    style={{ padding: '0.3rem 0.65rem', fontSize: '0.72rem' }}
                  >
                    {isRequestingAgentPairing
                      ? 'Preparing monitor...'
                      : agentPairing ? 'Renew Windows monitor code' : 'Pair Windows monitor'}
                  </button>
                )}
              </>
            ) : (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.74rem', color: 'var(--color-text-muted)' }}>
                <IconLock size={13} style={{ color: 'var(--color-primary)' }} />
                <span>Safe Exam Environment</span>
              </span>
            )}
          </div>

          {/* Right: Always-Visible Solution File Upload Area */}
          {exam?.allowFileUpload && (
            <div className="exam-room-ribbon-right">
              <input
                id="ribbon-solution-file"
                type="file"
                accept=".pdf,.txt,.html,.htm,.sql,.csv,.doc,.docx,.xlsx,.ppt,.pptx,.png,.jpg,.jpeg,.zip"
                multiple
                onChange={handleFileSelect}
                disabled={!examActive || isUploadingFile || attachedFiles.length + selectedFiles.length >= 10}
                style={{ display: 'none' }}
              />

              {selectedFiles.length > 0 ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                  <span
                    style={{
                      fontSize: '0.75rem',
                      fontWeight: 600,
                      color: 'var(--color-navy)',
                      background: '#fff',
                      border: '1px solid var(--color-border)',
                      borderRadius: '6px',
                      padding: '0.22rem 0.55rem',
                      maxWidth: '180px',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    title={selectedFiles.map((file) => file.name).join(', ')}
                  >
                    {selectedFiles.length} file{selectedFiles.length === 1 ? '' : 's'} selected
                  </span>
                  <button
                    type="button"
                    onClick={handleFileUpload}
                    disabled={isUploadingFile}
                    className="button button--primary"
                    style={{ padding: '0.28rem 0.75rem', fontSize: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
                  >
                    <IconUpload size={12} />
                    {isUploadingFile ? 'Uploading...' : 'Upload files'}
                  </button>
                  <button
                    type="button"
                    onClick={() => { setSelectedFiles([]); setFileUploadError(null); }}
                    disabled={isUploadingFile}
                    aria-label="Clear selected files"
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-text-muted)', padding: '0.2rem' }}
                  >
                    <IconX size={14} />
                  </button>
                </div>
              ) : attachedFiles.length > 0 ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <div className="ribbon-upload-success-chip">
                    <IconCheck size={13} strokeWidth={2.5} style={{ color: '#059669' }} />
                    <span>{attachedFiles.length}/10 file{attachedFiles.length === 1 ? '' : 's'} attached</span>
                  </div>
                  <label
                    htmlFor="ribbon-solution-file"
                    aria-disabled={attachedFiles.length >= 10}
                    style={{
                      cursor: attachedFiles.length >= 10 ? 'not-allowed' : 'pointer',
                      fontSize: '0.73rem',
                      fontWeight: 600,
                      color: 'var(--color-primary)',
                      textDecoration: 'underline',
                    }}
                  >
                    Add more
                  </label>
                </div>
              ) : (
                <label
                  htmlFor="ribbon-solution-file"
                  className="ribbon-upload-btn"
                  title="Attach up to 10 solution files, including a ZIP archive"
                >
                  <IconUpload size={13} />
                  <span>Attach solution files</span>
                  <span style={{ fontSize: '0.68rem', opacity: 0.8, fontWeight: 500 }}>(10 MB each, ZIP supported)</span>
                </label>
              )}

              {/* Feedback messages */}
              {fileUploadError && (
                <span style={{ color: 'var(--color-danger)', fontSize: '0.74rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  <IconAlert size={13} />
                  {fileUploadError}
                </span>
              )}
              {uploadSuccess && !fileUploadError && (
                <span style={{ color: 'var(--color-success)', fontSize: '0.74rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  <IconCheck size={13} />
                  {uploadSuccess}
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {agentPairingError && (
        <div role="alert" style={{ margin: '0.5rem 1rem', padding: '0.65rem 0.8rem', border: '1px solid var(--color-danger-border)', borderRadius: '0.6rem', color: 'var(--color-danger)', background: 'var(--color-danger-bg)', fontSize: '0.78rem' }}>
          {agentPairingError}
        </div>
      )}
      {agentPairing && (
        <section
          aria-label="Windows monitor pairing"
          style={{ margin: '0.5rem 1rem', padding: '0.8rem 1rem', border: '1px solid var(--color-border)', borderRadius: '0.75rem', background: 'var(--color-surface)', color: 'var(--color-text)', fontSize: '0.78rem' }}
        >
          <strong style={{ color: 'var(--color-navy)' }}>Windows monitor pairing code</strong>
          <p style={{ margin: '0.35rem 0 0.55rem', color: 'var(--color-text-muted)' }}>
            Start the school-provided Windows agent, then enter this API URL and code in its console. The code expires at{' '}
            {new Date(agentPairing.expiresAt).toLocaleTimeString()} and can be used once.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', gap: '0.4rem 0.75rem', alignItems: 'center' }}>
            <span>API URL</span>
            <code style={{ overflowWrap: 'anywhere' }}>{agentPairing.apiBaseUrl}</code>
            <span>Code</span>
            <code style={{ fontSize: '1.05rem', fontWeight: 800, letterSpacing: '0.18em' }}>{agentPairing.code}</code>
          </div>
          <p style={{ margin: '0.6rem 0 0', color: 'var(--color-text-muted)' }}>
            The user-mode agent observes permitted app processes and file-system changes in Documents, Desktop, and Downloads.
            It never reads file contents; file changes are un-attributed and may be unrelated to a permitted app.
          </p>
        </section>
      )}

      {/* Main Body — resizable split pane */}
      <main className="exam-room-body" ref={splitContainerRef}>
        {/* Left pane: Question List or PDF Viewer */}
        <section
          className="exam-room-sidebar"
          style={{ width: leftPaneWidth, flex: `0 0 ${leftPaneWidth}`, minWidth: 0, maxWidth: 'none' }}
          onCopy={(e) => e.preventDefault()}
          onCut={(e) => e.preventDefault()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div className="exam-room-sidebar-inner">
            {isPdf ? (
              exam.pdfPath ? (
                <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: 'var(--color-surface)' }}>
                  {pdfError && (
                    <div style={{ padding: '1rem', background: 'var(--color-danger-bg)', borderBottom: '1px solid var(--color-danger-border)' }}>
                      <p style={{ margin: 0, color: 'var(--color-danger)', fontWeight: 600, fontSize: '0.85rem' }}>{pdfError.message}</p>
                      <button type="button" onClick={() => window.location.reload()} className="button button--secondary" style={{ marginTop: '0.5rem', padding: '0.35rem 0.75rem', fontSize: '0.75rem' }}>
                        Reload PDF
                      </button>
                    </div>
                  )}

                  {isPdfLoading && !pdfBlob ? (
                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: 'var(--color-text-muted)' }}>
                      <div className="spinner" style={{ marginBottom: '1rem' }} />
                      <p style={{ fontSize: '0.875rem' }}>Loading question paper…</p>
                    </div>
                  ) : pdfBlob && pdfBlobUrl ? (
                    <object data={pdfBlobUrl} type="application/pdf" style={{ width: '100%', height: '100%', display: 'block', border: 'none' }}>
                      <div style={{ padding: '1.5rem', color: 'var(--color-text-muted)', textAlign: 'center' }}>
                        Unable to render PDF inside browser window. <a href={pdfBlobUrl} target="_blank" rel="noreferrer" style={{ color: 'var(--color-blue)', textDecoration: 'underline' }}>Open document</a>.
                      </div>
                    </object>
                  ) : (
                    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
                      No question paper loaded. Please refresh or contact exam supervisor.
                    </div>
                  )}
                </div>
              ) : (
                <div className="exam-room-empty-state">
                  <p style={{ margin: 0, color: 'var(--color-text-muted)' }}>No question paper uploaded for this exam.</p>
                </div>
              )
            ) : (
              <div style={{ display: 'flex', flex: 1, minHeight: 0, flexDirection: 'column' }}>
                <div style={{ padding: '1rem', borderBottom: '1px solid var(--color-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--color-blue)' }}>
                    Questions ({questions.length})
                  </span>
                  <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                    {answeredCount} of {questions.length} completed
                  </span>
                </div>
                <div className="exam-room-list-wrapper">
                  {questions.map((q, i) => {
                    const answered = !!answers[q.id];
                    const isActive = activeQuestionId === q.id;
                    return (
                      <button
                        key={q.id}
                        type="button"
                        onClick={() => {
                          setActiveQuestionId(q.id);
                          document.getElementById(`question-${q.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                        }}
                        className={`exam-room-question-button ${isActive ? 'exam-room-question-button--active' : ''} ${answered ? 'exam-room-question-button--answered' : ''}`}
                      >
                        <span className="exam-room-question-badge">
                          {answered ? <IconCheck size={12} strokeWidth={2.5} /> : i + 1}
                        </span>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <p style={{ margin: 0, fontSize: '0.85rem', fontWeight: 600, color: 'var(--color-navy)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {q.prompt}
                          </p>
                          <span style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>
                            {q.marks} mark{q.marks !== 1 ? 's' : ''}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Supporting File Upload Box (if permitted) */}
            {exam.allowFileUpload && (
              <div style={{ padding: '0.85rem 1rem', borderTop: '1px solid var(--color-border)', background: 'var(--color-bg)' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.35rem' }}>
                  <span style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--color-navy)', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                    <IconUpload size={13} style={{ color: 'var(--color-primary)' }} />
                    Solution Files ({attachedFiles.length}/10)
                  </span>
                  {attachedFiles.length > 0 && (
                    <span className="status-pill status-pill--info" style={{ fontSize: '0.65rem' }}>Attached</span>
                  )}
                </div>
                {attachedFiles.length > 0 && (
                  <ul style={{ margin: '0 0 0.5rem', paddingLeft: '1.2rem', color: 'var(--color-text-muted)', fontSize: '0.74rem' }}>
                    {attachedFiles.map((file) => <li key={file.id}>{file.fileName}</li>)}
                  </ul>
                )}
                <input
                  type="file"
                  multiple
                  accept=".pdf,.txt,.html,.htm,.sql,.csv,.doc,.docx,.xlsx,.ppt,.pptx,.png,.jpg,.jpeg,.zip"
                  onChange={handleFileSelect}
                  disabled={!examActive || isUploadingFile || attachedFiles.length + selectedFiles.length >= 10}
                  className="form-input"
                  style={{ fontSize: '0.75rem', padding: '0.35rem 0.5rem', background: '#fff' }}
                />
                <p style={{ margin: '0.3rem 0 0', color: 'var(--color-text-muted)', fontSize: '0.7rem' }}>
                  Up to 10 files, 10 MB each. ZIP archives are accepted and kept intact.
                </p>
                {selectedFiles.map((file, index) => (
                  <div key={`${file.name}-${file.lastModified}-${index}`} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: '0.35rem', gap: '0.5rem' }}>
                    <span style={{ fontSize: '0.74rem', color: 'var(--color-text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {file.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedFiles((current) => current.filter((pending) => pending !== file))}
                      disabled={isUploadingFile}
                      className="button button--outline"
                      style={{ padding: '0.2rem 0.5rem', fontSize: '0.7rem' }}
                    >
                      Remove
                    </button>
                  </div>
                ))}
                {selectedFiles.length > 0 && (
                  <button
                    type="button"
                    onClick={handleFileUpload}
                    disabled={isUploadingFile}
                    className="button button--primary"
                    style={{ marginTop: '0.45rem', padding: '0.35rem 0.75rem', fontSize: '0.74rem' }}
                  >
                    {isUploadingFile ? 'Uploading files…' : `Upload ${selectedFiles.length} selected`}
                  </button>
                )}
                {fileUploadError && (
                  <p style={{ margin: '0.35rem 0 0', color: 'var(--color-danger)', fontSize: '0.74rem' }}>{fileUploadError}</p>
                )}
                {uploadSuccess && (
                  <p style={{ margin: '0.35rem 0 0', color: 'var(--color-success)', fontSize: '0.74rem' }}>{uploadSuccess}</p>
                )}
              </div>
            )}
          </div>
        </section>

        {/* Drag handle divider */}
        <div
          className="exam-room-divider"
          onPointerDown={onDividerPointerDown}
          onPointerMove={onDividerPointerMove}
          onPointerUp={onDividerPointerEnd}
          onPointerCancel={onDividerPointerEnd}
          title="Drag to resize panels"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize question and answer panels"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            e.preventDefault();
            const rect = splitContainerRef.current?.getBoundingClientRect();
            if (!rect) return;
            const availableWidth = rect.width - e.currentTarget.getBoundingClientRect().width;
            const minPaneWidth = Math.min(280, availableWidth / 3);
            const leftWidth = clamp(
              (splitPct / 100) * availableWidth + (e.key === 'ArrowLeft' ? -24 : 24),
              minPaneWidth,
              availableWidth - minPaneWidth,
            );
            setSplitPct((leftWidth / availableWidth) * 100);
          }}
        >
          <div className="exam-room-divider-grip" />
        </div>

        {/* Right pane: Answer Form or Document Editor */}
        <section className="exam-room-content" style={{ flex: 1, minWidth: 0 }}>
          <div className="exam-room-content-inner">
            {isPdf ? (
              <ExamEditor
                content={answers.freeform ?? ''}
                onChange={handleFreeformChange}
                exam={exam}
                submission={submission}
              />
            ) : (
              <div>
                {questions.map((q, i) => (
                  <QuestionAnswer
                    key={q.id}
                    question={q}
                    index={i}
                    value={answers[q.id] ?? ''}
                    onChange={handleAnswerChange}
                  />
                ))}

                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '1.5rem', paddingBottom: '2rem' }}>
                  <button
                    type="button"
                    onClick={handleFinalSubmit}
                    disabled={isSubmitting}
                    className="button button--primary"
                    style={{ padding: '0.85rem 2.25rem', fontSize: '0.95rem' }}
                  >
                    {isSubmitting ? 'Submitting...' : 'Submit Examination Paper'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
