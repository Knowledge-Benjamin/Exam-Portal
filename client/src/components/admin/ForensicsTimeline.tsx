import { useState } from 'react';
import type { ForensicEvent } from '../../utils/forensicsTracker';
import { IconAlert, IconCheck, IconFileText, IconLock } from '../ui/Icons';
import { countWords } from '../../utils/forensicsTracker';

interface ForensicsTimelineProps {
  events?: ForensicEvent[] | null;
  studentName: string;
  studentRegNumber: string;
  answers?: Record<string, string> | null;
}

export function ForensicsTimeline({
  events,
  studentName,
  studentRegNumber,
  answers = {},
}: ForensicsTimelineProps) {
  const [filter, setFilter] = useState<'all' | 'spikes' | 'activity'>('all');
  const timeline: ForensicEvent[] = Array.isArray(events) ? [...events] : [];

  // Sort timeline chronologically
  timeline.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

  // Metrics computation
  const spikeCount = timeline.filter((e) => e.type === 'abnormal_paste').length;
  const activityEventCount = timeline.filter((event) =>
    ['app_switch', 'window_blur', 'permitted_app_opened', 'permitted_app_closed', 'permitted_app_observed'].includes(event.type),
  ).length;
  const totalWords = Object.entries(answers || {}).reduce(
    (acc, [key, value]) => key === 'freeformPlain' ? acc : acc + countWords(value),
    0,
  );

  const filteredTimeline = timeline.filter((e) => {
    if (filter === 'spikes') return e.type === 'abnormal_paste';
    if (filter === 'activity') return [
      'app_switch',
      'window_blur',
      'permitted_app_opened',
      'permitted_app_closed',
      'permitted_app_observed',
    ].includes(e.type);
    return true;
  });

  return (
    <div className="forensics-container">
      {/* ── Integrity Scorecard Header ── */}
      <div className="forensics-header">
        <div className="forensics-badge-row">
          <div>
            <span className="forensics-title">Forensic Keystroke &amp; Activity Audit</span>
            <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', marginTop: '3px' }}>
              Examinee: <strong style={{ color: 'var(--color-navy)' }}>{studentName}</strong> ({studentRegNumber})
            </div>
          </div>
          <span className={`forensics-alert-tag ${spikeCount > 0 ? 'is-flagged' : ''}`}>
            {spikeCount > 0 && <IconAlert size={14} />}
            <span>
              {spikeCount > 0
                ? `${spikeCount} heuristic flag${spikeCount !== 1 ? 's' : ''} for review`
                : 'No heuristic flags recorded'}
            </span>
          </span>
        </div>

        <p style={{ fontSize: '0.78rem', lineHeight: 1.5, color: 'var(--color-text-muted)', margin: '0.8rem 0 0' }}>
          These are browser-observed signals and heuristic flags, not proof of misconduct. The browser cannot identify
          which external app supplied clipboard text. Native process and file observations are user-mode telemetry that can be interrupted or modified;
          file changes are not attributed to an application. Missing events do not prove that no activity occurred.
        </p>

        {/* Quick Stat Tiles */}
        <div className="forensics-stats">
          <div className="forensics-stat-tile">
            <span className="forensics-stat-label">Total Words</span>
            <div className="forensics-stat-val text-navy">{totalWords}</div>
            <span className="forensics-stat-sub">Across all questions</span>
          </div>

          <div className="forensics-stat-tile">
            <span className="forensics-stat-label">Abnormal Spikes</span>
            <div className={`forensics-stat-val ${spikeCount > 0 ? 'text-danger' : 'text-emerald'}`}>
              {spikeCount}
            </div>
            <span className="forensics-stat-sub">Rapid paste buffer flags</span>
          </div>

          <div className="forensics-stat-tile">
            <span className="forensics-stat-label">App / focus activity</span>
            <div className="forensics-stat-val text-blue">{activityEventCount}</div>
            <span className="forensics-stat-sub">Browser and local process observations</span>
          </div>

          <div className="forensics-stat-tile">
            <span className="forensics-stat-label">Telemetry</span>
            <div className="forensics-stat-val" style={{ fontSize: '0.92rem' }}>
              {timeline.length > 0 ? 'Events recorded' : 'No events recorded'}
            </div>
            <span className="forensics-stat-sub">Not an integrity verdict</span>
          </div>
        </div>

        {/* Filter Tabs */}
        <div className="forensics-filter-bar">
          <div className="dash-tabs-group" style={{ padding: '2px' }}>
            <button
              type="button"
              onClick={() => setFilter('all')}
              className={`dash-tab-btn ${filter === 'all' ? 'active' : ''}`}
            >
              All Events ({timeline.length})
            </button>
            <button
              type="button"
              onClick={() => setFilter('spikes')}
              className={`dash-tab-btn ${filter === 'spikes' ? 'active' : ''}`}
            >
              Abnormal Spikes ({spikeCount})
            </button>
            <button
              type="button"
              onClick={() => setFilter('activity')}
              className={`dash-tab-btn ${filter === 'activity' ? 'active' : ''}`}
            >
              Apps and focus ({activityEventCount})
            </button>
          </div>
        </div>
      </div>

      {/* ── Chronological Visual Timeline ── */}
      <div className="forensics-timeline-stream">
        {filteredTimeline.length === 0 ? (
          <p className="text-muted" style={{ textAlign: 'center', padding: '2rem 1rem' }}>
            {timeline.length === 0
              ? 'No forensic events were recorded for this submission. This does not establish that no activity occurred.'
              : 'No events match this filter.'}
          </p>
        ) : (
          filteredTimeline.map((item, idx) => {
            const isSpike = item.type === 'abnormal_paste';
            const isPolicyViolation = item.type === 'policy_violation';
            const isClipboard = item.type === 'clipboard_copy' ||
              item.type === 'clipboard_cut' ||
              item.type === 'clipboard_paste';
            const isProcessEvent = item.type === 'permitted_app_opened'
              || item.type === 'permitted_app_closed'
              || item.type === 'permitted_app_observed';
            const isAppSwitch = item.type === 'app_switch' || item.type === 'window_blur' || isProcessEvent;
            const isSubmit = item.type === 'submission_completed';
            const isFile = item.type === 'file_attach' || item.type === 'file_upload_started' || item.type === 'file_change_observed';
            const isWhisper = item.type === 'proctor_whisper_received';

            const eventDate = new Date(item.timestamp);
            const timeStr = Number.isNaN(eventDate.getTime()) ? 'Unknown time' : eventDate.toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            });

            return (
              <div
                key={item.id || idx}
                className={`forensics-timeline-item ${isSpike ? 'is-spike' : ''} ${
                  isAppSwitch || isClipboard || isPolicyViolation ? 'is-app' : ''
                } ${isSubmit ? 'is-submit' : ''}`}
              >
                <div className="forensics-timeline-line" />
                <div className="forensics-timeline-dot">
                  {isSpike || isPolicyViolation ? (
                    <IconAlert size={12} />
                  ) : isSubmit ? (
                    <IconCheck size={12} />
                  ) : isFile ? (
                    <IconFileText size={12} />
                  ) : isWhisper ? (
                    <IconLock size={12} />
                  ) : (
                    <span className="dot-inner" />
                  )}
                </div>

                <div className="forensics-timeline-card">
                  <div className="forensics-card-head">
                    <span className="forensics-time-badge">{timeStr}</span>
                    <span
                      className={`forensics-type-pill ${
                        isSpike || isPolicyViolation
                          ? 'pill-danger'
                          : isSubmit
                          ? 'pill-success'
                          : isAppSwitch
                          ? 'pill-info'
                          : 'pill-muted'
                      }`}
                    >
                      {isSpike
                        ? '⚠️ Abnormal Word-Count Spike'
                        : isPolicyViolation
                        ? 'Security Policy'
                        : isAppSwitch
                        ? isProcessEvent ? 'Permitted app process' : 'Browser focus/visibility'
                        : isClipboard
                        ? 'Clipboard Activity'
                        : isSubmit
                        ? 'Submission'
                        : isFile
                        ? item.type === 'file_change_observed'
                          ? 'Unattributed file change'
                          : item.type === 'file_upload_started' ? 'Upload Started' : 'File Upload'
                        : item.type === 'agent_status'
                        ? 'Windows agent status'
                        : isWhisper
                        ? 'Proctor Whisper'
                        : 'Writing Progress'}
                    </span>
                  </div>

                  <h4 className="forensics-card-title">{item.title}</h4>
                  <p className="forensics-card-desc">{item.description}</p>

                  {item.metadata?.pasteWordCount && (
                    <div className="forensics-spike-highlight">
                      <strong>Heuristic flag:</strong> A rapid word-count change was observed; this alone does not establish how the text was entered.
                      {item.metadata.pasteWordCount} words appeared in{' '}
                      {item.metadata.durationSeconds || '<2'}s.
                    </div>
                  )}

                  {item.metadata?.fileName && (
                    <div className="forensics-file-tag">
                      <IconFileText size={13} />
                      <span>{item.metadata.fileName}</span>
                    </div>
                  )}
                  {item.type === 'file_change_observed' && (
                    <p className="forensics-card-desc">
                      Observed in {item.metadata?.directory || 'a monitored user folder'}
                      {item.metadata?.changeAction ? ` (${item.metadata.changeAction})` : ''}.
                      {' '}No process attribution is available.
                      {Array.isArray(item.metadata?.permittedAppsRunning) && item.metadata.permittedAppsRunning.length > 0
                        ? ` Permitted app process(es) were running at the time: ${item.metadata.permittedAppsRunning.join(', ')}.`
                        : ' No permitted app process was observed running at the time.'}
                    </p>
                  )}
                  {item.metadata?.sourceLabel && (
                    <p className="forensics-card-desc">
                      <strong>Observed source/match:</strong> {item.metadata.sourceLabel}
                    </p>
                  )}
                  {item.metadata?.locationLabel && (
                    <p className="forensics-card-desc">
                      <strong>Observed location:</strong> {item.metadata.locationLabel}
                    </p>
                  )}
                  {isClipboard && typeof item.metadata?.clipboardText === 'string' && (
                    <details style={{ marginTop: '0.75rem' }}>
                      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
                        View captured clipboard text ({item.metadata.clipboardText.length} characters)
                      </summary>
                      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '18rem', overflow: 'auto', marginTop: '0.5rem' }}>
                        {item.metadata.clipboardText || '(empty selection)'}
                      </pre>
                    </details>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
