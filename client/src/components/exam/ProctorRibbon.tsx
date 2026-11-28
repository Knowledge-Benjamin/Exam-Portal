import { useEffect, useState } from 'react';
import type { ProctorNotice } from '../../hooks/useSocket';
import { IconCheck, IconLock, IconX } from '../ui/Icons';

interface ProctorRibbonProps {
  activeNotice: ProctorNotice | null;
  noticesHistory: ProctorNotice[];
  onDismissActive: () => void;
  onSelectNotice?: (notice: ProctorNotice) => void;
}

export function ProctorRibbon({
  activeNotice,
  noticesHistory,
  onDismissActive,
}: ProctorRibbonProps) {
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [progressWidth, setProgressWidth] = useState(100);

  // Auto-dismiss countdown for normal broadcast announcements (14 seconds)
  useEffect(() => {
    if (!activeNotice) return;
    if (activeNotice.type === 'whisper') {
      // Whispers stay until explicitly acknowledged so the student doesn't miss private proctor instructions
      setProgressWidth(100);
      return;
    }

    const duration = 14000;
    const intervalTime = 100;
    const step = (intervalTime / duration) * 100;

    setProgressWidth(100);
    const timer = setInterval(() => {
      setProgressWidth((prev) => {
        if (prev <= step) {
          clearInterval(timer);
          onDismissActive();
          return 0;
        }
        return prev - step;
      });
    }, intervalTime);

    return () => clearInterval(timer);
  }, [activeNotice, onDismissActive]);

  const isBroadcast = activeNotice?.type === 'broadcast';
  const isWhisper = activeNotice?.type === 'whisper';
  const isUrgent = activeNotice?.priority === 'urgent';

  return (
    <>
      {/* ── Active Ambient Sliding Banner ── */}
      {activeNotice && (
        <div
          className={`proctor-banner-wrap ${
            isWhisper ? 'proctor-banner--whisper' : 'proctor-banner--broadcast'
          } ${isUrgent ? 'is-urgent' : ''}`}
          role="alert"
          aria-live="assertive"
        >
          <div className="proctor-banner-inner">
            <div className="proctor-banner-top">
              <div className="proctor-banner-tag">
                {isWhisper ? (
                  <>
                    <IconLock size={13} />
                    <span>Private Proctor Whisper</span>
                    <span className="proctor-banner-confidential">• Only visible to you</span>
                  </>
                ) : (
                  <>
                    <span className="proctor-pulse-beacon" />
                    <span>Official Exam Announcement</span>
                    {isUrgent && <span className="proctor-urgent-badge">Urgent</span>}
                  </>
                )}
              </div>

              <div className="proctor-banner-meta">
                <span className="proctor-banner-sender">{activeNotice.senderName}</span>
                <button
                  type="button"
                  className="proctor-banner-close"
                  onClick={onDismissActive}
                  aria-label="Acknowledge and close notification"
                  title="Acknowledge and dismiss"
                >
                  <IconX size={15} />
                </button>
              </div>
            </div>

            <div className="proctor-banner-body">
              <p className="proctor-banner-text">{activeNotice.message}</p>
            </div>

            <div className="proctor-banner-actions">
              {noticesHistory.length > 1 && (
                <button
                  type="button"
                  className="proctor-link-btn"
                  onClick={() => {
                    onDismissActive();
                    setShowHistoryModal(true);
                  }}
                >
                  All Notices ({noticesHistory.length})
                </button>
              )}

              <button
                type="button"
                className={`button button--sm ${
                  isWhisper ? 'button--secondary' : 'button--highlight'
                }`}
                style={{ marginLeft: 'auto', padding: '0.35rem 0.85rem' }}
                onClick={onDismissActive}
              >
                <IconCheck size={13} />
                <span>{isWhisper ? 'Understood' : 'Got it'}</span>
              </button>
            </div>

            {/* Subtle auto-dismiss countdown bar for non-whisper broadcasts */}
            {isBroadcast && (
              <div
                className="proctor-progress-track"
                style={{ transform: `scaleX(${progressWidth / 100})` }}
              />
            )}
          </div>
        </div>
      )}

      {/* ── Persistent History / Review Drawer Modal ── */}
      {showHistoryModal && (
        <div className="proctor-history-overlay" onClick={() => setShowHistoryModal(false)}>
          <div
            className="proctor-history-card"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Exam Announcements and Notices"
          >
            <div className="proctor-history-head">
              <div>
                <h3 className="proctor-history-title">Exam Notices &amp; Clarifications</h3>
                <p className="panel-subtitle">Official communications from exam invigilators</p>
              </div>
              <button
                type="button"
                className="button button--ghost button--sm"
                onClick={() => setShowHistoryModal(false)}
              >
                <IconX size={16} />
              </button>
            </div>

            <div className="proctor-history-list">
              {noticesHistory.length === 0 ? (
                <p className="text-muted" style={{ textAlign: 'center', padding: '2rem 1rem' }}>
                  No announcements recorded for this session.
                </p>
              ) : (
                noticesHistory.map((item) => (
                  <div
                    key={item.id}
                    className={`proctor-history-item ${
                      item.type === 'whisper' ? 'is-whisper' : 'is-broadcast'
                    }`}
                  >
                    <div className="proctor-history-item-top">
                      <span className="proctor-history-badge">
                        {item.type === 'whisper' ? '🔒 Private Whisper' : '📢 Announcement'}
                      </span>
                      <span className="proctor-history-time">
                        {new Date(item.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                    <p className="proctor-history-item-msg">{item.message}</p>
                    <div className="proctor-history-item-sender">Sent by {item.senderName}</div>
                  </div>
                ))
              )}
            </div>

            <div className="proctor-history-foot">
              <button
                type="button"
                className="button button--secondary button--sm"
                onClick={() => setShowHistoryModal(false)}
              >
                Close Notices
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * Pinned ribbon button to show in the ExamRoom header so students can view notice history anytime.
 */
export function ProctorRibbonBadge({
  count,
  hasUnreadWhisper,
  onClick,
}: {
  count: number;
  hasUnreadWhisper?: boolean;
  onClick: () => void;
}) {
  if (count <= 0) return null;

  return (
    <button
      type="button"
      onClick={onClick}
      className={`proctor-pinned-pill ${hasUnreadWhisper ? 'has-whisper' : ''}`}
      title="View proctor announcements and clarifications"
      aria-label="View exam announcements"
    >
      <span className="proctor-pinned-beacon" />
      <span>{hasUnreadWhisper ? '🔒 Proctor Message' : `📢 ${count} Notice${count !== 1 ? 's' : ''}`}</span>
    </button>
  );
}
