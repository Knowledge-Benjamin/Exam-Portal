import { useState, useEffect } from 'react';
import { IconAlert, IconLock, IconX } from '../ui/Icons';

export interface WhisperTarget {
  submissionId: string;
  studentName: string;
  studentRegNumber: string;
}

interface ProctorMessengerModalProps {
  isOpen: boolean;
  mode: 'broadcast' | 'whisper';
  target?: WhisperTarget | null;
  activeCount: number;
  onClose: () => void;
  onSendBroadcast: (message: string, priority: 'normal' | 'urgent') => Promise<void>;
  onSendWhisper: (submissionId: string, message: string, priority: 'normal' | 'urgent') => Promise<void>;
}

const BROADCAST_PRESETS = [
  'Clarification on Question: Please assume...',
  'Correction on Question Paper: Note that...',
  'Time Notice: 15 minutes remaining until auto-submission.',
  'Please ensure all your written answers and file attachments are saved.',
];

const WHISPER_PRESETS = [
  'Please face your webcam and keep your eyes on the screen.',
  'Please close all unpermitted background applications immediately.',
  'Maintain examination silence. Do not look away from your workspace.',
  'Your network feed stalled. Please check your connection.',
];

export function ProctorMessengerModal({
  isOpen,
  mode,
  target,
  activeCount,
  onClose,
  onSendBroadcast,
  onSendWhisper,
}: ProctorMessengerModalProps) {
  const [message, setMessage] = useState('');
  const [priority, setPriority] = useState<'normal' | 'urgent'>('normal');
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (isOpen) {
      setMessage('');
      setPriority('normal');
      setError('');
    }
  }, [isOpen, mode, target]);

  if (!isOpen) return null;

  const isWhisper = mode === 'whisper';
  const presets = isWhisper ? WHISPER_PRESETS : BROADCAST_PRESETS;

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = message.trim();
    if (!trimmed) {
      setError('Please enter a message before sending.');
      return;
    }
    if (isWhisper && !target?.submissionId) {
      setError('No student targeted for whisper.');
      return;
    }

    setIsSending(true);
    setError('');

    try {
      if (isWhisper && target) {
        await onSendWhisper(target.submissionId, trimmed, priority);
      } else {
        await onSendBroadcast(trimmed, priority);
      }
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to send message. Please retry.');
    } finally {
      setIsSending(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      handleSubmit();
    }
  };

  return (
    <div className="proctor-modal-overlay" onClick={onClose}>
      <div
        className="proctor-modal-card"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={isWhisper ? 'Send Private Whisper' : 'Broadcast to All Students'}
      >
        <div className="proctor-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
            <span
              className={`proctor-modal-badge ${
                isWhisper ? 'proctor-modal-badge--whisper' : 'proctor-modal-badge--broadcast'
              }`}
            >
              {isWhisper ? <IconLock size={14} /> : <span>📢</span>}
              <span>{isWhisper ? 'Live Proctor Whisper' : 'Exam Hall Broadcast'}</span>
            </span>

            {isWhisper ? (
              <span className="proctor-recipient-pill">
                To: <strong style={{ color: 'var(--color-navy)' }}>{target?.studentName}</strong> ({target?.studentRegNumber})
              </span>
            ) : (
              <span className="proctor-recipient-pill">
                To: All <strong>{activeCount}</strong> online examinees
              </span>
            )}
          </div>

          <button
            type="button"
            className="button button--ghost button--sm"
            onClick={onClose}
            aria-label="Close"
          >
            <IconX size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="proctor-modal-form">
          {error && (
            <div className="dash-alert dash-alert-error" style={{ padding: '0.65rem 0.85rem', fontSize: '0.82rem' }}>
              <IconAlert size={14} />
              <span>{error}</span>
            </div>
          )}

          {/* Quick Presets for invigilators */}
          <div>
            <label className="form-label" style={{ fontSize: '0.74rem', marginBottom: '0.35rem' }}>
              Quick Presets (Click to insert):
            </label>
            <div className="proctor-presets-grid">
              {presets.map((p, idx) => (
                <button
                  key={idx}
                  type="button"
                  className="proctor-preset-chip"
                  onClick={() => setMessage(p)}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>

          {/* Message Area */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <label className="form-label" htmlFor="proctorMsg">
                {isWhisper ? 'Private Warning / Message' : 'Announcement Content'}
              </label>
              <span style={{ fontSize: '0.72rem', color: message.length > 450 ? 'var(--color-danger)' : 'var(--color-text-muted)' }}>
                {message.length}/500
              </span>
            </div>
            <textarea
              id="proctorMsg"
              rows={4}
              maxLength={500}
              autoFocus
              required
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                isWhisper
                  ? 'Type private instructions or a gentle caution for this student...'
                  : 'Type an official announcement or clarification for all examinees...'
              }
              className="form-input"
              style={{ fontSize: '0.92rem', resize: 'vertical' }}
            />
            <span style={{ fontSize: '0.71rem', color: 'var(--color-text-muted)', marginTop: '0.25rem', display: 'block' }}>
              Press <kbd style={{ padding: '0.1rem 0.35rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: '4px' }}>Ctrl + Enter</kbd> to send immediately.
            </span>
          </div>

          {/* Priority Toggle */}
          <div className="proctor-priority-row">
            <span style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--color-text-secondary)' }}>
              Notice Level:
            </span>
            <div className="dash-tabs-group" style={{ padding: '2px' }}>
              <button
                type="button"
                onClick={() => setPriority('normal')}
                className={`dash-tab-btn ${priority === 'normal' ? 'active' : ''}`}
                style={{ padding: '0.3rem 0.75rem', fontSize: '0.78rem' }}
              >
                Standard Notice
              </button>
              <button
                type="button"
                onClick={() => setPriority('urgent')}
                className={`dash-tab-btn ${priority === 'urgent' ? 'active' : ''}`}
                style={{ padding: '0.3rem 0.75rem', fontSize: '0.78rem', color: priority === 'urgent' ? 'var(--color-danger)' : undefined }}
              >
                ⚠️ Urgent Warning
              </button>
            </div>
          </div>

          <div className="proctor-modal-actions">
            <button
              type="button"
              className="button button--secondary"
              onClick={onClose}
              disabled={isSending}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSending || !message.trim()}
              className={`button ${isWhisper ? 'button--primary' : 'button--highlight'}`}
            >
              {isSending ? (
                'Dispatching...'
              ) : isWhisper ? (
                <>
                  <IconLock size={14} />
                  <span>Send Whisper →</span>
                </>
              ) : (
                <>
                  <span>📢 Broadcast Announcement →</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
