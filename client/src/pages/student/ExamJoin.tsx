import { useState, useRef, useCallback, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import axios from 'axios';

const PIN_LENGTH = 6;

type PendingJoinRequest = {
  requestId: string;
  requestToken: string;
  isRejoin: boolean;
  studentName?: string;
  studentRegNumber?: string;
};

type RestoredJoinRequest = {
  request: PendingJoinRequest;
  wasApproved: boolean;
};

function formatOpeningCountdown(totalSeconds: number): string {
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [days, hours, minutes, seconds].map((value) => String(value).padStart(2, '0')).join(':');
}

export function ExamJoin() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();

  const [digits, setDigits] = useState<string[]>(Array(PIN_LENGTH).fill(''));
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const [examTitle, setExamTitle] = useState('');
  const [examAccessOpensAt, setExamAccessOpensAt] = useState<string | null>(null);
  const [serverTimeOffsetMs, setServerTimeOffsetMs] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [examInfoError, setExamInfoError] = useState('');
  const [requestCheckError, setRequestCheckError] = useState('');
  const [joinMode, setJoinMode] = useState<'pin' | 'manual'>('pin');
  const [studentName, setStudentName] = useState('');
  const [studentRegNumber, setStudentRegNumber] = useState('');
  const [pendingJoin, setPendingJoin] = useState<PendingJoinRequest | null>(null);
  const [restoredJoinRequest, setRestoredJoinRequest] = useState<RestoredJoinRequest | null>(null);
  const [verified, setVerified] = useState<{
    studentName: string;
    studentRegNumber: string;
  } | null>(null);

  const inputRefs = useRef<(HTMLInputElement | null)[]>(Array(PIN_LENGTH).fill(null));

  useEffect(() => {
    if (!token) return;
    axios.get(`/seb/join/${token}/info`)
      .then(({ data }) => {
        setExamTitle(data.examTitle);
        setExamAccessOpensAt(typeof data.accessOpensAt === 'string' ? data.accessOpensAt : null);
        const serverTime = typeof data.serverTime === 'string' ? Date.parse(data.serverTime) : NaN;
        if (Number.isFinite(serverTime)) {
          setServerTimeOffsetMs(serverTime - Date.now());
          setNow(serverTime);
        }
      })
      .catch((err: unknown) => {
        const message = axios.isAxiosError(err)
          ? err.response?.data?.error || 'Unable to load exam information.'
          : 'Unable to load exam information.';
        setExamInfoError(message);
      });
  }, [token]);

  useEffect(() => {
    if (!examAccessOpensAt) return;
    const opensAt = Date.parse(examAccessOpensAt);
    if (!Number.isFinite(opensAt)) return;

    const serverNow = Date.now() + serverTimeOffsetMs;
    setNow(serverNow);
    if (serverNow >= opensAt) return;

    const interval = window.setInterval(() => {
      const currentTime = Date.now() + serverTimeOffsetMs;
      setNow(currentTime);
      if (currentTime >= opensAt) window.clearInterval(interval);
    }, 1000);
    return () => window.clearInterval(interval);
  }, [examAccessOpensAt, serverTimeOffsetMs]);

  useEffect(() => {
    if (!token) return;
    const savedCredentialKey = `exam_join_credential_${token}`;
    const savedRequestKey = `exam_join_request_${token}`;
    let savedCredential: string | null = null;
    let savedRequest: string | null = null;
    try {
      savedCredential = localStorage.getItem(savedCredentialKey);
      savedRequest = savedCredential
        || localStorage.getItem(savedRequestKey)
        || sessionStorage.getItem(savedRequestKey);
    } catch {
      setRequestCheckError('Browser storage is unavailable. Keep this page open while you use the exam.');
    }
    if (savedRequest) {
      try {
        const request = JSON.parse(savedRequest) as PendingJoinRequest;
        if (request.requestId && request.requestToken) {
          setRestoredJoinRequest({
            request: { ...request, isRejoin: Boolean(request.isRejoin || savedCredential) },
            wasApproved: Boolean(savedCredential),
          });
          setJoinMode('manual');
        } else {
          try {
            localStorage.removeItem(savedCredentialKey);
            localStorage.removeItem(savedRequestKey);
            sessionStorage.removeItem(savedRequestKey);
          } catch {
            setRequestCheckError('Could not clear an invalid saved join request. You can still request access below.');
          }
        }
      } catch {
        try {
          localStorage.removeItem(savedCredentialKey);
          localStorage.removeItem(savedRequestKey);
          sessionStorage.removeItem(savedRequestKey);
        } catch {
          setRequestCheckError('Could not clear an invalid saved join request. You can still request access below.');
        }
      }
    } else {
      inputRefs.current[0]?.focus();
    }
  }, [token]);

  useEffect(() => {
    if (!pendingJoin || !token) return;

    const checkRequest = async () => {
      try {
        const res = await axios.get(
          `/seb/join/${token}/requests/${pendingJoin.requestId}`,
          {
            headers: {
              'x-join-request-token': pendingJoin.requestToken,
              'x-join-student-name': pendingJoin.studentName,
              'x-join-student-reg-number': pendingJoin.studentRegNumber,
            },
            withCredentials: true,
          },
        );

        if (res.data.status === 'approved' && res.data.examToken) {
          try {
            sessionStorage.setItem(`exam_token_${res.data.examId}`, res.data.examToken);
            sessionStorage.setItem('current_exam_token', res.data.examToken);
          } catch {
            setRequestCheckError('Could not save this session locally. Keep this page open until your exam is loaded.');
          }
          try {
            localStorage.setItem(
              `exam_join_credential_${token}`,
              JSON.stringify(pendingJoin),
            );
            localStorage.removeItem(`exam_join_request_${token}`);
            sessionStorage.removeItem(`exam_join_request_${token}`);
          } catch {
            setRequestCheckError('Access was approved, but could not be saved for a future rejoin. Keep this page open until your exam is loaded.');
          }
          setVerified({
            studentName: res.data.studentName,
            studentRegNumber: res.data.studentRegNumber,
          });
          setPendingJoin(null);
          setTimeout(() => {
            navigate(`/exam/${res.data.examId}`, { state: { examToken: res.data.examToken } });
          }, 1200);
        } else if (res.data.status === 'rejected') {
          try {
            localStorage.removeItem(`exam_join_credential_${token}`);
            localStorage.removeItem(`exam_join_request_${token}`);
            sessionStorage.removeItem(`exam_join_request_${token}`);
          } catch {
            setRequestCheckError('Could not clear the rejected request from browser storage.');
          }
          setPendingJoin(null);
          setError('Your request was not approved. Please speak with the exam supervisor.');
        } else if (res.data.status === 'completed') {
          try {
            localStorage.removeItem(`exam_join_credential_${token}`);
            localStorage.removeItem(`exam_join_request_${token}`);
            sessionStorage.removeItem(`exam_join_request_${token}`);
          } catch {
            setRequestCheckError('Could not clear the completed request from browser storage.');
          }
          setPendingJoin(null);
          setError('This attempt has already been submitted and cannot be reopened.');
        } else {
          setRequestCheckError('');
        }
      } catch (err: unknown) {
        if (
          axios.isAxiosError(err)
          && err.response?.status === 403
          && typeof err.response.data?.error === 'string'
          && err.response.data.error.includes('do not match this join request')
        ) {
          try {
            localStorage.removeItem(`exam_join_credential_${token}`);
            localStorage.removeItem(`exam_join_request_${token}`);
            sessionStorage.removeItem(`exam_join_request_${token}`);
          } catch {
            setRequestCheckError('Could not clear the saved request. Clear this browser storage before trying again.');
          }
          setPendingJoin(null);
          setError('The entered details do not match the saved request. Check the candidate details, then request staff approval again.');
          return;
        }
        setRequestCheckError('Unable to check approval right now. Keep this page open while you wait.');
      }
    };

    checkRequest();
    const interval = window.setInterval(checkRequest, 30000);
    return () => window.clearInterval(interval);
  }, [navigate, pendingJoin, token]);

  const pin = digits.join('');
  const isFull = pin.length === PIN_LENGTH && digits.every((d) => d !== '');
  const accessOpensAtMs = examAccessOpensAt ? Date.parse(examAccessOpensAt) : NaN;
  const secondsUntilAccess = Number.isFinite(accessOpensAtMs)
    ? Math.max(0, Math.ceil((accessOpensAtMs - now) / 1000))
    : 0;
  const showOpeningCountdown = Number.isFinite(accessOpensAtMs) && secondsUntilAccess > 0;
  const openingCountdown = formatOpeningCountdown(secondsUntilAccess);

  const focusAt = useCallback((index: number) => {
    const el = inputRefs.current[Math.max(0, Math.min(PIN_LENGTH - 1, index))];
    el?.focus();
    el?.select();
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>, idx: number) => {
    if (e.key === 'Backspace') {
      e.preventDefault();
      if (digits[idx] !== '') {
        const next = [...digits]; next[idx] = ''; setDigits(next);
      } else if (idx > 0) {
        const next = [...digits]; next[idx - 1] = ''; setDigits(next); focusAt(idx - 1);
      }
    } else if (e.key === 'ArrowLeft')  { e.preventDefault(); focusAt(idx - 1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); focusAt(idx + 1); }
      else if (e.key === 'Enter' && isFull) { handleJoinPin(); }
  };

  const handleInput = (e: React.ChangeEvent<HTMLInputElement>, idx: number) => {
    const val = e.target.value.replace(/\D/g, '');
    if (!val) return;
    const chars = val.split('').slice(0, PIN_LENGTH - idx);
    const next = [...digits];
    chars.forEach((c, i) => { if (idx + i < PIN_LENGTH) next[idx + i] = c; });
    setDigits(next);
    focusAt(Math.min(idx + chars.length, PIN_LENGTH - 1));
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>, idx: number) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '');
    if (!pasted) return;
    const chars = pasted.split('').slice(0, PIN_LENGTH - idx);
    const next = [...digits];
    chars.forEach((c, i) => { if (idx + i < PIN_LENGTH) next[idx + i] = c; });
    setDigits(next);
    focusAt(Math.min(idx + chars.length, PIN_LENGTH - 1));
  };

  const handleJoinPin = async () => {
    if (!isFull) return;
    setIsLoading(true);
    setError('');
    setVerified(null);
    try {
      const res = await axios.post(`/seb/join-with-pin/${token}`, { pin }, { withCredentials: true });
      if (res.data.ok) {
        if (res.data.examToken) {
          try {
            sessionStorage.setItem(`exam_token_${res.data.examId}`, res.data.examToken);
            sessionStorage.setItem('current_exam_token', res.data.examToken);
          } catch {}
        }
        setVerified({ studentName: res.data.studentName, studentRegNumber: res.data.studentRegNumber });
        setTimeout(() => { navigate(`/exam/${res.data.examId}`, { state: { examToken: res.data.examToken } }); }, 1500);
      }
    } catch (err: any) {
      const msg = err.response?.data?.error || err.response?.data?.message || 'Invalid PIN. Please check and try again.';
      setError(msg);
      setDigits(Array(PIN_LENGTH).fill(''));
      setTimeout(() => focusAt(0), 0);
    } finally {
      setIsLoading(false);
    }
  };

  const handleJoinManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !studentName.trim() || !studentRegNumber.trim()) return;

    setIsLoading(true);
    setError('');
    setRequestCheckError('');
    try {
      const { data: approvalMode } = await axios.get(
        `/seb/join/${token}/approval-mode`,
        { withCredentials: true },
      );
      if (approvalMode.approvalRequired !== true) {
        throw new Error('The exam server did not confirm staff approval is required.');
      }

      if (restoredJoinRequest) {
        setPendingJoin({
          ...restoredJoinRequest.request,
          studentName: studentName.trim(),
          studentRegNumber: studentRegNumber.trim(),
        });
        setRestoredJoinRequest(null);
        return;
      }

      const res = await axios.post(
        `/seb/join/${token}`,
        { studentName: studentName.trim(), studentRegNumber: studentRegNumber.trim() },
        { withCredentials: true },
      );
      if (res.data.examToken) {
        setError('The exam server tried to grant access without staff approval. No exam was opened. Contact the supervisor to update the exam server.');
        return;
      }
      if (!res.data.requestId || !res.data.requestToken) {
        throw new Error('The exam server returned an invalid approval request. Contact the supervisor.');
      }
      const request: PendingJoinRequest = {
        requestId: res.data.requestId,
        requestToken: res.data.requestToken,
        isRejoin: Boolean(res.data.isRejoin),
        studentName: studentName.trim(),
        studentRegNumber: studentRegNumber.trim(),
      };
      setPendingJoin(request);
      try {
        localStorage.setItem(`exam_join_request_${token}`, JSON.stringify(request));
        sessionStorage.setItem(`exam_join_request_${token}`, JSON.stringify(request));
      } catch {
        setRequestCheckError('Keep this page open while you wait; this request could not be saved for recovery after closing the browser.');
      }
    } catch (err: unknown) {
      if (axios.isAxiosError(err) && err.response?.status === 404) {
        setError('The exam server does not support staff-approved entry yet. No access request was submitted. Contact the supervisor to update the exam server.');
      } else if (axios.isAxiosError(err)) {
        setError(err.response?.data?.error || err.response?.data?.message || 'Unable to request exam access.');
      } else if (err instanceof Error) {
        setError(err.message);
      } else {
        setError('Unable to request exam access.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="exam-join-screen">
      <div className="exam-join-card">
        {/* Brand */}
        <div className="exam-join-brand">
          <img src="/logo_asset.png" alt="Multitech Business School" className="exam-join-logo" />
          <span className="exam-join-brand-name">Multitech<br />Business School</span>
        </div>

        <h1 className="exam-join-heading">Exam Verification</h1>
        <p className="exam-join-sub" role="status" aria-live="polite">
          {examTitle
            ? <>Joining exam: <strong>{examTitle}</strong></>
            : examInfoError
              ? 'Exam information is unavailable. Confirm this link with your supervisor.'
              : 'Loading exam information…'}
        </p>
        {showOpeningCountdown && (
          <div
            className="exam-join-countdown"
            role="timer"
            aria-label={`Exam access opens in ${openingCountdown}`}
          >
            <span className="exam-join-countdown-label">Exam access opens in</span>
            <strong>{openingCountdown}</strong>
            <span className="exam-join-countdown-units" aria-hidden="true">
              <span>Days</span>
              <span>Hours</span>
              <span>Minutes</span>
              <span>Seconds</span>
            </span>
          </div>
        )}
        <p className="exam-join-sub">
          Enter your 6-digit PIN from the student portal
        </p>

        {error && (
          <div className="exam-auth-error" role="alert" style={{ marginBottom: '1.25rem' }}>
            <svg width="18" height="18" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <span>{error}</span>
          </div>
        )}

        {requestCheckError && !pendingJoin && (
          <p role="status" style={{ color: 'var(--color-text-muted)', fontSize: '0.8rem' }}>{requestCheckError}</p>
        )}

        {verified ? (
          <div style={{ textAlign: 'center', padding: '1.5rem 0' }}>
            <div style={{
              width: 56, height: 56, borderRadius: '50%', background: '#dcfce7',
              border: '2px solid #bbf7d0', display: 'flex', alignItems: 'center',
              justifyContent: 'center', margin: '0 auto 1rem',
            }}>
              <svg width="28" height="28" fill="none" viewBox="0 0 24 24" stroke="#16a34a">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <p style={{ fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: '#16a34a', marginBottom: '0.4rem' }}>Verified</p>
            <p style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--color-navy)', margin: '0 0 0.2rem' }}>{verified.studentName}</p>
            <p style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', margin: '0 0 0.75rem' }}>{verified.studentRegNumber}</p>
            <p style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Starting your assessment…</p>
          </div>
        ) : pendingJoin ? (
          <div style={{ textAlign: 'center', padding: '1.5rem 0' }}>
            <p style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--color-navy)' }}>
              Waiting for staff approval
            </p>
            <p style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem', lineHeight: 1.6 }}>
              Please show your identification to the exam supervisor. Access will begin after they approve your request.
              {pendingJoin.isRejoin && ' Your existing unfinished attempt will be resumed.'}
            </p>
            {requestCheckError && (
              <p role="status" style={{ color: 'var(--color-text-muted)', fontSize: '0.8rem' }}>{requestCheckError}</p>
            )}
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1.25rem' }}>
              <button
                type="button"
                className="button button--outline"
                onClick={() => { setJoinMode('pin'); setError(''); }}
                aria-pressed={joinMode === 'pin'}
                style={{ flex: 1, borderColor: joinMode === 'pin' ? 'var(--color-primary)' : undefined }}
              >
                Student PIN
              </button>
              <button
                type="button"
                className="button button--outline"
                onClick={() => { setJoinMode('manual'); setError(''); }}
                aria-pressed={joinMode === 'manual'}
                style={{ flex: 1, borderColor: joinMode === 'manual' ? 'var(--color-primary)' : undefined }}
              >
                Staff approval
              </button>
            </div>

            {joinMode === 'pin' ? (
              <>
                <div className="exam-pin-row" role="group" aria-label="6-digit exam PIN">
                  {digits.map((digit, idx) => (
                    <input
                      key={idx}
                      ref={(el) => { inputRefs.current[idx] = el; }}
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={digit}
                      aria-label={`PIN digit ${idx + 1}`}
                      className="exam-pin-box"
                      onChange={(e) => handleInput(e, idx)}
                      onKeyDown={(e) => handleKeyDown(e, idx)}
                      onPaste={(e) => handlePaste(e, idx)}
                      onFocus={(e) => e.target.select()}
                      disabled={isLoading}
                      autoComplete="off"
                    />
                  ))}
                </div>
                <button
                  type="button"
                  className="exam-auth-submit"
                  onClick={handleJoinPin}
                  disabled={!isFull || isLoading}
                >
                  {isLoading ? 'Verifying…' : 'Enter Exam'}
                </button>
                <p style={{ marginTop: '1.25rem', fontSize: '0.8rem', color: 'var(--color-text-muted)', textAlign: 'center' }}>
                  Your PIN is in <strong>Student Portal → Online Exams</strong>
                </p>
              </>
            ) : (
              <form onSubmit={handleJoinManual}>
                {restoredJoinRequest && (
                  <p role="status" style={{ color: 'var(--color-text-muted)', fontSize: '0.85rem', lineHeight: 1.6 }}>
                    A {restoredJoinRequest.wasApproved ? 'previously approved attempt' : 'saved access request'} is available on this browser.
                    Enter the same candidate name and registration number, then continue to check its status.
                  </p>
                )}
                <label style={{ display: 'block', marginBottom: '0.9rem', color: 'var(--color-text-muted)', fontSize: '0.85rem' }}>
                  Full name
                  <input
                    className="form-input"
                    value={studentName}
                    onChange={(e) => setStudentName(e.target.value)}
                    required
                    minLength={2}
                    maxLength={100}
                    autoComplete="name"
                    style={{ marginTop: '0.35rem' }}
                  />
                </label>
                <label style={{ display: 'block', marginBottom: '0.9rem', color: 'var(--color-text-muted)', fontSize: '0.85rem' }}>
                  Registration number
                  <input
                    className="form-input"
                    value={studentRegNumber}
                    onChange={(e) => setStudentRegNumber(e.target.value)}
                    required
                    minLength={2}
                    maxLength={50}
                    autoComplete="off"
                    style={{ marginTop: '0.35rem' }}
                  />
                </label>
                <button type="submit" className="exam-auth-submit" disabled={isLoading}>
                  {isLoading
                    ? (restoredJoinRequest ? 'Checking saved request…' : 'Requesting approval…')
                    : restoredJoinRequest
                      ? (restoredJoinRequest.wasApproved ? 'Resume approved attempt' : 'Check saved request')
                      : 'Request staff approval'}
                </button>
                <p style={{ marginTop: '1rem', fontSize: '0.8rem', color: 'var(--color-text-muted)', textAlign: 'center' }}>
                  Your supervisor will verify your identification before granting access.
                </p>
              </form>
            )}
          </>
        )}
      </div>
    </div>
  );
}
