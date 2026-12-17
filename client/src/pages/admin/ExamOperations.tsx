import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../api';
import type { Exam } from '../../types';
import { formatDate } from '../../utils/formatters';
import { useJoinRequestEvents } from '../../hooks/useJoinRequestEvents';
import { IconActivity, IconAlert, IconCheck, IconClipboard, IconFileText, IconRefresh } from '../../components/ui/Icons';

type JoinRequest = {
  id: string;
  examId: string;
  examTitle: string;
  courseCode: string;
  studentName: string;
  studentRegNumber: string;
  status: 'pending' | 'approving';
  isRejoin: boolean;
  createdAt: string;
};

type RequestFilter = 'all' | 'new' | 'rejoin';
type OperationsTab = 'approvals' | 'submissions';

export function ExamOperations() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [requests, setRequests] = useState<JoinRequest[]>([]);
  const [exams, setExams] = useState<Exam[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [processingRequestId, setProcessingRequestId] = useState<string | null>(null);
  const [decisionError, setDecisionError] = useState('');
  const [search, setSearch] = useState('');
  const [requestFilter, setRequestFilter] = useState<RequestFilter>('all');
  const activeTab: OperationsTab = searchParams.get('view') === 'submissions' ? 'submissions' : 'approvals';
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const refreshInProgress = useRef(false);
  const requestRefreshInProgress = useRef(false);
  const requestRefreshPending = useRef(false);

  const refreshRequests = useCallback(async () => {
    if (requestRefreshInProgress.current) {
      requestRefreshPending.current = true;
      return;
    }
    requestRefreshInProgress.current = true;
    try {
      do {
        requestRefreshPending.current = false;
        try {
          const { data } = await api.get('/exams/join-requests');
          setRequests(data.requests ?? []);
          setError('');
          setLastUpdated(new Date());
        } catch (err: unknown) {
          const message = typeof err === 'object' && err !== null && 'error' in err && typeof err.error === 'string'
            ? err.error
            : 'Unable to refresh candidate join requests.';
          setError(message);
        }
      } while (requestRefreshPending.current);
    } finally {
      requestRefreshInProgress.current = false;
    }
  }, []);

  const joinRequestsConnected = useJoinRequestEvents(() => {
    void refreshRequests();
  });

  const handleTabChange = (tab: OperationsTab) => {
    const nextParams = new URLSearchParams(searchParams);
    if (tab === 'approvals') nextParams.delete('view');
    else nextParams.set('view', tab);
    setSearchParams(nextParams, { replace: true });
  };

  const refresh = useCallback(async () => {
    if (refreshInProgress.current) return;
    refreshInProgress.current = true;
    setIsRefreshing(true);
    try {
      const [examsRes, archivedExamsRes] = await Promise.all([
        api.get('/exams'),
        api.get('/exams?archived=true'),
      ]);
      setExams([...(examsRes.data.exams ?? []), ...(archivedExamsRes.data.exams ?? [])]);
      await refreshRequests();
    } catch (err: unknown) {
      const message = typeof err === 'object' && err !== null && 'error' in err && typeof err.error === 'string'
        ? err.error
        : 'Unable to refresh exam operations.';
      setError(message);
    } finally {
      refreshInProgress.current = false;
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [refreshRequests]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const duplicateRequestIds = useMemo(() => {
    const counts = new Map<string, number>();
    for (const request of requests) {
      const key = `${request.examId}:${request.studentRegNumber.trim().toLowerCase()}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return new Set(
      requests
        .filter((request) =>
          (counts.get(`${request.examId}:${request.studentRegNumber.trim().toLowerCase()}`) ?? 0) > 1,
        )
        .map((request) => request.id),
    );
  }, [requests]);

  const query = search.trim().toLowerCase();
  const visibleRequests = requests.filter((request) => {
    if (requestFilter === 'new' && request.isRejoin) return false;
    if (requestFilter === 'rejoin' && !request.isRejoin) return false;
    if (!query) return true;
    return [
      request.examTitle,
      request.courseCode,
      request.studentName,
      request.studentRegNumber,
    ].some((value) => value.toLowerCase().includes(query));
  });

  const visibleExams = exams
    .filter((exam) => exam.status !== 'draft')
    .filter((exam) => {
      if (!query) return true;
      return [exam.title, exam.erpCourseCode].some((value) => (value ?? '').toLowerCase().includes(query));
    })
    .sort((a, b) => {
      if (a.status === 'active' && b.status !== 'active') return -1;
      if (a.status !== 'active' && b.status === 'active') return 1;
      if (a.archivedAt && !b.archivedAt) return 1;
      if (!a.archivedAt && b.archivedAt) return -1;
      return new Date(b.startTime).getTime() - new Date(a.startTime).getTime();
    });
  const submissionWorkspaceCount = exams.filter((exam) => exam.status !== 'draft').length;

  const handleDecision = async (request: JoinRequest, decision: 'approve' | 'reject') => {
    if (request.status !== 'pending') return;
    const confirmation = decision === 'approve'
      ? `Confirm you have checked ${request.studentName}'s identification and registration number before approving access to "${request.examTitle}".`
      : `Reject ${request.studentName}'s request to join "${request.examTitle}"?`;
    if (!window.confirm(confirmation)) return;

    setProcessingRequestId(request.id);
    setDecisionError('');
    try {
      await api.post(`/exams/${request.examId}/join-requests/${request.id}/${decision}`, {});
      await refreshRequests();
    } catch (err: unknown) {
      const message = typeof err === 'object' && err !== null && 'error' in err && typeof err.error === 'string'
        ? err.error
        : `Unable to ${decision} this request. Refresh the queue and try again if it is still pending.`;
      setDecisionError(message);
      await refreshRequests();
    } finally {
      setProcessingRequestId(null);
    }
  };

  if (isLoading) {
    return (
      <div className="dash-loading-container">
        <div className="spinner" />
        <p className="dash-loading-text">Loading exam operations...</p>
      </div>
    );
  }

  return (
    <div className="settings-page page-animate exam-operations">
      <header className="dash-top-row">
        <div>
          <h1 className="dash-heading">Exam Operations</h1>
          <p className="dash-subheading">
            Review candidate access requests across your exams and quickly open submission downloads.
          </p>
        </div>
        <button
          type="button"
          className="button button--outline"
          onClick={() => void refresh()}
          disabled={isRefreshing}
        >
          <IconRefresh size={15} />
          {isRefreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      </header>

      <section className="exam-operations-summary" aria-label="Queue summary">
        <div className="exam-operations-summary-card">
          <span className="exam-operations-summary-label">Awaiting decision</span>
          <strong>{requests.filter((request) => request.status === 'pending').length}</strong>
          <span>Across active exams</span>
        </div>
        <div className="exam-operations-summary-card">
          <span className="exam-operations-summary-label">In progress</span>
          <strong>{requests.filter((request) => request.status === 'approving').length}</strong>
          <span>Being handled by another invigilator</span>
        </div>
        <div className="exam-operations-summary-card">
          <span className="exam-operations-summary-label">Submission workspaces</span>
          <strong>{submissionWorkspaceCount}</strong>
          <span>Published and archived exams</span>
        </div>
      </section>

      <section className="panel-card panel-card--accent exam-operations-panel">
        <div className="exam-operations-toolbar">
          <div className="exam-operations-tabs" role="group" aria-label="Exam operations views">
            <button
              type="button"
              aria-pressed={activeTab === 'approvals'}
              className={`exam-operations-tab ${activeTab === 'approvals' ? 'is-active' : ''}`}
              onClick={() => handleTabChange('approvals')}
            >
              <IconCheck size={15} />
              Join approvals
              <span className="exam-operations-count">{requests.length}</span>
            </button>
            <button
              type="button"
              aria-pressed={activeTab === 'submissions'}
              className={`exam-operations-tab ${activeTab === 'submissions' ? 'is-active' : ''}`}
              onClick={() => handleTabChange('submissions')}
            >
              <IconClipboard size={15} />
              Submission downloads
            </button>
          </div>
          <label className="exam-operations-search">
            <span className="visually-hidden">Search by candidate, registration number, course, or exam</span>
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={activeTab === 'approvals' ? 'Search candidate, ID, course, or exam' : 'Search course or exam'}
            />
          </label>
        </div>

        {error && (
          <div className="panel-card panel-card--danger exam-operations-message" role="alert">
            <IconAlert size={16} />
            <span>{error}</span>
            <button type="button" className="button button--outline button--sm" onClick={() => void refresh()}>
              Retry
            </button>
          </div>
        )}
        {decisionError && (
          <div className="panel-card panel-card--danger exam-operations-message" role="alert">
            <IconAlert size={16} />
            <span>{decisionError}</span>
            <button type="button" className="button button--outline button--sm" onClick={() => setDecisionError('')}>
              Dismiss
            </button>
          </div>
        )}

        {activeTab === 'approvals' ? (
          <>
            <div className="exam-operations-filter-row">
              <div className="exam-operations-filter" role="group" aria-label="Filter join requests">
                {([
                  ['all', 'All requests'],
                  ['new', 'New joins'],
                  ['rejoin', 'Rejoins'],
                ] as const).map(([filter, label]) => (
                  <button
                    key={filter}
                    type="button"
                    className={requestFilter === filter ? 'is-active' : ''}
                    onClick={() => setRequestFilter(filter)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="exam-operations-updated">
                {lastUpdated ? `Updated ${lastUpdated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })} · ` : ''}
                {joinRequestsConnected ? 'Live updates connected' : 'Live updates disconnected · use Refresh to check'}
              </span>
            </div>

            {visibleRequests.length === 0 ? (
              <div className="exam-operations-empty">
                {error ? <IconAlert size={24} /> : <IconCheck size={24} />}
                <strong>
                  {error
                    ? 'Could not load the request queue'
                    : requests.length === 0
                      ? 'No pending join requests'
                      : 'No requests match your filters'}
                </strong>
                <span>
                  {error
                    ? 'Refresh the queue before making approval decisions.'
                    : 'Requests from all your active exams will appear here.'}
                </span>
              </div>
            ) : (
              <div className="exam-operations-request-list">
                {visibleRequests.map((request) => (
                  <article className="exam-operations-request" key={request.id}>
                    <div className="exam-operations-request-main">
                      <div className="exam-operations-request-identity">
                        <strong>{request.studentName}</strong>
                        <span className="exam-operations-reg">{request.studentRegNumber}</span>
                        {request.isRejoin && <span className="status-pill status-pill--info">Rejoin · unfinished attempt</span>}
                        {duplicateRequestIds.has(request.id) && (
                          <span className="status-pill status-pill--warning">Duplicate request · verify before acting</span>
                        )}
                      </div>
                      <div className="exam-operations-request-exam">
                        <span>{request.examTitle}</span>
                        <span>{request.courseCode} · Requested {formatDate(request.createdAt)}</span>
                      </div>
                    </div>
                    <div className="exam-operations-request-actions">
                      {request.status === 'approving' ? (
                        <span className="status-pill status-pill--working">Approval in progress</span>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="button button--primary button--sm"
                            disabled={processingRequestId !== null || !!error}
                            onClick={() => void handleDecision(request, 'approve')}
                          >
                            {processingRequestId === request.id ? 'Processing…' : 'Approve'}
                          </button>
                          <button
                            type="button"
                            className="button button--outline button--sm"
                            disabled={processingRequestId !== null || !!error}
                            onClick={() => void handleDecision(request, 'reject')}
                          >
                            Reject
                          </button>
                        </>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </>
        ) : (
          <div className="exam-operations-exam-list">
            {visibleExams.length === 0 ? (
              <div className="exam-operations-empty">
                <IconFileText size={24} />
                <strong>No published exams found</strong>
                <span>Published, closed, and archived exams will appear here for submission review and downloads.</span>
              </div>
            ) : visibleExams.map((exam) => (
              <article className="exam-operations-exam" key={exam.id}>
                <div className="exam-operations-exam-icon">
                  <IconActivity size={18} />
                </div>
                <div className="exam-operations-exam-info">
                  <div className="exam-operations-exam-title">
                    <span className="dash-course-pill">{exam.erpCourseCode || 'General'}</span>
                    <span className={`dash-status-pill ${exam.archivedAt ? 'status-archived' : exam.status === 'active' ? 'status-live' : 'status-closed'}`}>
                      {!exam.archivedAt && exam.status === 'active' && <span className="status-live-dot" />}
                      {exam.archivedAt ? 'Archived' : exam.status === 'active' ? 'Live' : 'Closed'}
                    </span>
                  </div>
                  <strong>{exam.title}</strong>
                  <span>{formatDate(exam.startTime)}</span>
                </div>
                <Link
                  to={`/dashboard/exams/${exam.id}/submissions`}
                  className="button button--secondary button--sm"
                >
                  Review &amp; download
                </Link>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
