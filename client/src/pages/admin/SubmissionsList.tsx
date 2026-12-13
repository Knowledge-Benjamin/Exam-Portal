import { useState, useEffect } from 'react';
import { useParams } from 'react-router-dom';
import DOMPurify from 'dompurify';
import { zipSync } from 'fflate';
import { api } from '../../api';
import type { Exam, Submission, Question } from '../../types';
import { formatDate } from '../../utils/formatters';
import { useSubmissionStatus } from '../../hooks/useSubmissionStatus';
import { ExamWorkspaceNav } from '../../components/admin/ExamWorkspaceNav';
import { ForensicsTimeline } from '../../components/admin/ForensicsTimeline';

type ExamJoinRequest = {
  id: string;
  studentName: string;
  studentRegNumber: string;
  status: 'pending' | 'approving';
  isRejoin: boolean;
  createdAt: string;
};

// `stripHtml` was removed in favor of rendering sanitized HTML with DOMPurify
// kept previous logic in git history if plain-text conversion is required later

const escapeHtml = (str: string) =>
  String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

// Sanitize HTML to prevent XSS attacks while preserving formatting
const sanitizeHtml = (html: string): string => {
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ['b', 'i', 'em', 'strong', 'u', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'br', 'code', 'pre', 'div'],
    ALLOWED_ATTR: [],
    KEEP_CONTENT: true,
  });
};

export function SubmissionsList() {
  const { id } = useParams<{ id: string }>();
  
  const [exam, setExam] = useState<Exam | null>(null);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');
  
  const [selectedSubmission, setSelectedSubmission] = useState<Submission | null>(null);
  const [viewTab, setViewTab] = useState<'answers' | 'forensics'>('answers');
  const [marks, setMarks] = useState<number>(0);
  const [teacherNote, setTeacherNote] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [joinRequests, setJoinRequests] = useState<ExamJoinRequest[]>([]);
  const [joinRequestError, setJoinRequestError] = useState('');
  const [joinRequestsRouteMissing, setJoinRequestsRouteMissing] = useState(false);
  const [processingJoinRequestId, setProcessingJoinRequestId] = useState<string | null>(null);
  const [packagingSubmissionId, setPackagingSubmissionId] = useState<string | null>(null);

  // Track real-time submission status (active, left, submitted)
  const submissionStatusMap = useSubmissionStatus(id);

  const fetchJoinRequests = async () => {
    try {
      const { data } = await api.get(`/exams/${id}/join-requests`);
      setJoinRequests(data.requests);
      setJoinRequestError('');
    } catch (err: unknown) {
      const message = typeof err === 'object' && err !== null && 'error' in err && typeof err.error === 'string'
        ? err.error
        : typeof err === 'object' && err !== null && 'message' in err && typeof err.message === 'string'
          ? err.message
          : 'Unable to load candidate join requests.';
      const routeMissing = typeof message === 'string'
        && message.includes('Route GET')
        && message.includes('/join-requests');
      setJoinRequestsRouteMissing(routeMissing);
      setJoinRequestError(routeMissing
        ? 'The exam server is outdated: its candidate approval endpoint is missing. Ask the administrator to redeploy the latest server before using manual approval.'
        : `Unable to load candidate join requests: ${message}`);
    }
  };

  useEffect(() => {
    fetchData();
  }, [id]);

  useEffect(() => {
    fetchJoinRequests();
    const interval = window.setInterval(() => {
      if (!joinRequestsRouteMissing) void fetchJoinRequests();
    }, 5000);
    return () => window.clearInterval(interval);
  }, [id, joinRequestsRouteMissing]);

  const fetchData = async () => {
    try {
      const [examRes, qRes, subRes] = await Promise.all([
        api.get(`/exams/${id}`),
        api.get(`/exams/${id}/questions`),
        api.get(`/submissions/${id}`),
      ]);
      setExam(examRes.data.exam);
      setQuestions(qRes.data.questions);
      setSubmissions(subRes.data.submissions);
    } catch (err: any) {
      setError('Failed to load submissions data');
    } finally {
      setIsLoading(false);
    }
  };

  const totalPossibleMarks = questions.reduce((sum, q) => sum + q.marks, 0);

  const handleMarkSubmission = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSubmission) return;

    setIsSaving(true);
    try {
      const { data } = await api.patch(`/submissions/mark/${selectedSubmission.id}`, {
        marksAwarded: marks,
        teacherNote,
      });
      setSubmissions(submissions.map(s =>
        s.id === selectedSubmission.id ? { ...s, ...data.submission } : s
      ));
      setSelectedSubmission(null);
    } catch (err: any) {
      alert(err.error || 'Failed to save marks');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDownloadPdf = async (sub: Submission, includeUploadedFile = false) => {
    const html2pdf = (await import('html2pdf.js')).default;
    const isFreeform = !!sub.answers?.freeform;
    let contentHtml = '';
    const examDate = exam?.startTime ? new Date(exam.startTime) : null;
    const scheduledDate = examDate && !Number.isNaN(examDate.getTime())
      ? examDate.toLocaleDateString(undefined, { day: '2-digit', month: 'long', year: 'numeric' })
      : '—';
    const submittedAt = sub.submittedAt ? new Date(sub.submittedAt) : null;
    const submissionTime = submittedAt && !Number.isNaN(submittedAt.getTime())
      ? submittedAt.toLocaleString(undefined, {
        day: '2-digit',
        month: 'long',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
      : 'Not submitted';
    const assessmentLabel = exam?.assessmentType === 'coursework'
      ? 'Coursework'
      : exam?.assessmentType === 'final_exam'
        ? 'Final examination'
        : 'Examination';

    if (isFreeform) {
      const html = sub.answers.freeform || '<em>No answer provided</em>';
      const sanitized = sanitizeHtml(html);
      contentHtml = `<div class="answer-content answer-content--freeform">${sanitized}</div>`;
    } else {
      contentHtml = questions.map((q, i) => {
        const ansRaw = sub.answers?.[q.id] || '<em>No answer provided</em>';
        const ansHtml = q.type === 'long_answer' ? sanitizeHtml(String(ansRaw)) : escapeHtml(String(ansRaw)).replace(/\n/g, '<br>');
        return `
            <section class="answer-question">
              <div class="answer-question-heading">
                <strong>Question ${i + 1}</strong>
                <span>${q.marks} mark${q.marks !== 1 ? 's' : ''}</span>
              </div>
              <div class="answer-question-prompt">${escapeHtml(q.prompt)}</div>
              <div class="answer-content">${ansHtml}</div>
            </section>
          `;
      }).join('');
    }

    const wrapper = document.createElement('div');
    wrapper.innerHTML = `
      <article class="answer-pdf">
        <header class="answer-pdf-header">
          <div class="answer-pdf-masthead">
            <img class="answer-pdf-logo" src="${window.location.origin}/logo_asset.png" alt="Multitech Business School">
          </div>
          <div class="answer-pdf-title">
            <div class="answer-pdf-eyebrow">${assessmentLabel}</div>
            <h1>${escapeHtml(exam?.title ?? 'Examination')}</h1>
            <div class="answer-pdf-meta">
              <span><strong>Course</strong> ${escapeHtml(exam?.erpCourseCode || '—')}</span>
              <span><strong>Date</strong> ${scheduledDate}</span>
              <span><strong>Duration</strong> ${exam?.durationMinutes ?? '—'} minutes</span>
              <span><strong>Submission time</strong> ${escapeHtml(submissionTime)}</span>
            </div>
          </div>
          <div class="answer-pdf-candidate">
            <div><span>Candidate name</span><strong>${escapeHtml(sub.studentName || 'Candidate')}</strong></div>
            <div><span>Registration number</span><strong>${escapeHtml(sub.studentRegNumber || '—')}</strong></div>
          </div>
        </header>
        <section class="answer-pdf-response">
          <div class="answer-pdf-response-heading">Candidate response</div>
          ${contentHtml || '<p class="answer-pdf-empty">No answer provided.</p>'}
        </section>
      </article>
    `;

    const style = document.createElement('style');
    style.textContent = `
      .answer-pdf {
        width: 178mm;
        color: #27364b;
        background: #fff;
        font-family: Inter, Arial, sans-serif;
        font-size: 10pt;
        line-height: 1.7;
      }
      .answer-pdf-header { margin-bottom: 9mm; }
      .answer-pdf-masthead {
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 0 0 5mm;
        border-bottom: 2px solid #174b8f;
      }
      .answer-pdf-logo { display: block; width: 96mm; max-width: 100%; height: auto; }
      .answer-pdf-title { padding: 7mm 0 5mm; }
      .answer-pdf-eyebrow {
        margin-bottom: 1.5mm;
        color: #2363a5;
        font-size: 8pt;
        font-weight: 800;
        letter-spacing: 1.5px;
        text-transform: uppercase;
      }
      .answer-pdf-title h1 {
        margin: 0;
        color: #142a47;
        font-size: 20pt;
        font-weight: 700;
        line-height: 1.3;
        overflow-wrap: anywhere;
      }
      .answer-pdf-meta {
        display: flex;
        flex-wrap: wrap;
        gap: 3mm 8mm;
        margin-top: 3mm;
        color: #53647b;
        font-size: 8.5pt;
      }
      .answer-pdf-meta strong { margin-right: 1mm; color: #263b58; }
      .answer-pdf-candidate {
        display: grid;
        grid-template-columns: 1.3fr 1fr;
        gap: 7mm;
        padding: 4mm 5mm;
        border: 1px solid #dbe3ec;
        border-left: 3px solid #2363a5;
        background: #f8fafc;
      }
      .answer-pdf-candidate div { display: flex; flex-direction: column; gap: 1mm; }
      .answer-pdf-candidate span {
        color: #68788d;
        font-size: 7pt;
        font-weight: 700;
        letter-spacing: 1px;
        text-transform: uppercase;
      }
      .answer-pdf-candidate strong { color: #172d4a; font-size: 9.5pt; overflow-wrap: anywhere; }
      .answer-pdf-response-heading {
        margin-bottom: 4mm;
        padding-bottom: 2mm;
        border-bottom: 1px solid #dce3eb;
        color: #263b58;
        font-size: 8pt;
        font-weight: 800;
        letter-spacing: 1.2px;
        text-transform: uppercase;
      }
      .answer-content {
        color: #27364b;
        font-size: 10pt;
        line-height: 1.8;
        overflow-wrap: anywhere;
        text-align: justify;
        text-justify: inter-word;
      }
      .answer-content--freeform { min-height: 180mm; }
      .answer-content p { margin: 0 0 3mm; }
      .answer-content h1, .answer-content h2, .answer-content h3,
      .answer-content h4, .answer-question-prompt {
        color: #173b69;
        font-weight: 700;
        line-height: 1.4;
        text-align: left;
      }
      .answer-content h1 { margin: 5mm 0 2mm; font-size: 16pt; }
      .answer-content h2 { margin: 4mm 0 2mm; font-size: 13pt; }
      .answer-content h3, .answer-content h4 { margin: 3mm 0 1.5mm; font-size: 11pt; }
      .answer-content ul, .answer-content ol { margin: 0 0 3mm; padding-left: 7mm; }
      .answer-content blockquote {
        margin: 3mm 0;
        padding-left: 4mm;
        border-left: 2px solid #2363a5;
        color: #52647a;
        font-style: italic;
        text-align: left;
      }
      .answer-content code {
        color: #174b8f;
        font-family: Consolas, monospace;
        font-size: 9pt;
      }
      .answer-question {
        margin-bottom: 7mm;
        padding-bottom: 5mm;
        border-bottom: 1px solid #dce3eb;
      }
      .answer-question-heading {
        display: flex;
        justify-content: space-between;
        margin-bottom: 2mm;
        color: #174b8f;
        font-size: 8pt;
        font-weight: 800;
        letter-spacing: 0.5px;
        text-transform: uppercase;
      }
      .answer-question-heading span { color: #68788d; font-weight: 600; }
      .answer-question-prompt { margin-bottom: 3mm; font-size: 10pt; }
      .answer-pdf-empty { color: #68788d; font-style: italic; }
    `;
    document.head.appendChild(style);

    try {
      const logo = wrapper.querySelector('img');
      if (logo && !logo.complete) {
        await new Promise<void>((resolve, reject) => {
          logo.onload = () => resolve();
          logo.onerror = () => reject(new Error('Unable to load the Multitech logo for the answer-sheet PDF.'));
        });
      }
      if (logo && logo.naturalWidth === 0) {
        throw new Error('Unable to load the Multitech logo for the answer-sheet PDF.');
      }
      await document.fonts.ready;

      const pdfWorker = html2pdf().set({
        margin: [14, 16, 20, 16],
        filename: `${sub.studentName.replace(/\s+/g, '_')}_${(exam?.title ?? 'exam').replace(/\s+/g, '_')}.pdf`,
        image: { type: 'jpeg', quality: 0.97 },
        html2canvas: { scale: 2, useCORS: true, backgroundColor: '#ffffff' },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
        pagebreak: { mode: ['css', 'legacy'], avoid: ['.answer-question', 'img', 'blockquote', 'pre'] },
      }).from(wrapper).toPdf();

      const pdf = await pdfWorker.get('pdf');
      const pageCount = pdf.getNumberOfPages();
      const pageWidth = pdf.internal.pageSize.getWidth();
      const pageHeight = pdf.internal.pageSize.getHeight();
      for (let page = 1; page <= pageCount; page += 1) {
        pdf.setPage(page);
        pdf.setDrawColor(220, 227, 235);
        pdf.setLineWidth(0.3);
        pdf.line(16, pageHeight - 14, pageWidth - 16, pageHeight - 14);
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(7);
        pdf.setTextColor(100, 116, 139);
        pdf.text('MULTITECH BUSINESS SCHOOL  ·  EXAMINATION ANSWER SCRIPT', 16, pageHeight - 9);
        pdf.text(`Page ${page} of ${pageCount}`, pageWidth - 16, pageHeight - 9, { align: 'right' });
      }

      const submittedFiles = sub.submissionFiles?.length
        ? sub.submissionFiles
        : sub.submissionFileId && sub.submissionFileName
          ? [{ id: '', fileName: sub.submissionFileName }]
          : [];

      if (includeUploadedFile && submittedFiles.length > 0) {
        const [pdfBlob, ...uploadedFiles] = await Promise.all([
          pdfWorker.output('blob') as Promise<Blob>,
          ...submittedFiles.map((file) => api.get(
            `/submissions/file/${sub.id}${file.id ? `/${encodeURIComponent(file.id)}` : ''}`,
            { responseType: 'arraybuffer' },
          )),
        ]);
        const safeStudentName = (sub.studentName || 'candidate')
          .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
          .trim()
          .replace(/\s+/g, '_')
          .slice(0, 100);
        const safeRegNumber = (sub.studentRegNumber || 'registration')
          .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
          .slice(0, 100);
        const folderName = `${safeStudentName}_${safeRegNumber}`;
        const archiveEntries: Record<string, Uint8Array> = {
          [`${folderName}/Answer_Booklet.pdf`]: new Uint8Array(await pdfBlob.arrayBuffer()),
        };
        submittedFiles.forEach((file, index) => {
          const safeFileName = file.fileName
            .split(/[\\/]/)
            .pop()!
            .replace(/[<>:"|?*\x00-\x1f]/g, '_')
            .slice(0, 160) || 'uploaded-submission';
          archiveEntries[`${folderName}/Attachments/${String(index + 1).padStart(2, '0')}_${safeFileName}`] =
            new Uint8Array(uploadedFiles[index].data);
        });
        const archive = zipSync(archiveEntries);
        const archiveBlob = new Blob([archive], { type: 'application/zip' });
        const archiveUrl = URL.createObjectURL(archiveBlob);
        const link = document.createElement('a');
        link.href = archiveUrl;
        link.download = `${folderName}_submission.zip`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        window.setTimeout(() => URL.revokeObjectURL(archiveUrl), 1000);
      } else {
        await pdfWorker.save();
      }
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to generate the answer-sheet PDF.');
    } finally {
      document.head.removeChild(style);
    }
  };

  const handleDownloadPackage = async (sub: Submission) => {
    setPackagingSubmissionId(sub.id);
    try {
      await handleDownloadPdf(sub, true);
    } finally {
      setPackagingSubmissionId(null);
    }
  };

  const handleJoinRequestDecision = async (request: ExamJoinRequest, decision: 'approve' | 'reject') => {
    const action = decision === 'approve' ? 'approve' : 'reject';
    const confirmation = decision === 'approve'
      ? `Confirm that you have checked ${request.studentName}'s identification and registration number before approving access.`
      : `Reject the exam access request for ${request.studentName}?`;
    if (!window.confirm(confirmation)) return;

    setProcessingJoinRequestId(request.id);
    setJoinRequestError('');
    try {
      await api.post(`/exams/${id}/join-requests/${request.id}/${action}`, {});
      await fetchJoinRequests();
      if (decision === 'approve') await fetchData();
    } catch (err: any) {
      setJoinRequestError(err.response?.data?.error || `Unable to ${action} this request.`);
    } finally {
      setProcessingJoinRequestId(null);
    }
  };

  if (isLoading) return (
    <div className="page-content submission-placeholder" style={{ minHeight: '24rem' }}>
      <div className="submission-list-item-title" style={{ width: '18rem', height: '1.25rem', background: 'var(--color-border)', marginBottom: '1.25rem' }} />
      <div className="submission-layout" style={{ minHeight: '16rem' }}>
        <div className="panel-card panel-card--accent" style={{ minHeight: '100%' }} />
        <div className="panel-card panel-card--accent" style={{ minHeight: '100%' }} />
      </div>
    </div>
  );
  if (!exam) return <div className="submission-placeholder">Exam not found</div>;

  const getStatusBadge = (sub: Submission) => {
    const realtimeStatus = submissionStatusMap[sub.id];
    
    // If submission is finalized, show marking status
    if (sub.isFinal) {
      if (sub.marksAwarded !== undefined && sub.marksAwarded !== null) {
        return <span className="status-pill status-pill--highlight">Marked</span>;
      }
      return <span className="status-pill status-pill--highlight">Needs Marking</span>;
    }

    // If not finalized, show real-time status
    if (realtimeStatus === 'active') {
      return <span className="status-pill status-pill--working">Working</span>;
    } else if (realtimeStatus === 'left') {
      return <span className="status-pill status-pill--left">Left Exam</span>;
    } else {
      // No real-time status yet (hasn't joined room yet, or old exam)
      return <span className="status-pill status-pill--idle">Idle</span>;
    }
  };

  return (
    <div className="settings-page page-animate">
      <ExamWorkspaceNav
        examId={exam.id}
        title={exam.title}
        courseCode={exam.erpCourseCode || 'General'}
        status={exam.status}
        assessmentType={exam.assessmentType}
        submittedCount={submissions.filter((s) => s.isFinal).length}
        actions={
          <div className="dash-assessment-pill" style={{ fontSize: '0.78rem', padding: '0.4rem 0.85rem' }}>
            Total Marks: <strong style={{ marginLeft: '4px', color: 'var(--color-navy)' }}>{totalPossibleMarks}</strong>
          </div>
        }
      />

      {error && (
        <div className="panel-card panel-card--danger">
          {error}
        </div>
      )}

      <section className="panel-card panel-card--accent" style={{ marginBottom: '1.25rem' }}>
        <div className="panel-header">
          <div>
            <p className="panel-card__subtitle">Candidate access requests</p>
            <p style={{ margin: '0.35rem 0 0', color: 'var(--color-text-muted)', fontSize: '0.85rem' }}>
              Verify each candidate’s identification in person before approving.
            </p>
          </div>
          <span className="status-pill status-pill--idle">{joinRequests.length} pending</span>
        </div>
        {joinRequestError && (
          <>
            <div className="panel-card panel-card--danger" role="alert">{joinRequestError}</div>
            <button
              type="button"
              className="button button--outline"
              onClick={() => {
                setJoinRequestsRouteMissing(false);
                void fetchJoinRequests();
              }}
            >
              Retry loading requests
            </button>
          </>
        )}
        {joinRequests.length === 0 ? (
          <p className="submission-placeholder">No candidate access requests.</p>
        ) : (
          <div className="submission-list__items">
            {joinRequests.map((request) => (
              <div key={request.id} className="submission-list-item">
                <div className="panel-header">
                  <div>
                    <p className="submission-list-item-title">{request.studentName}</p>
                    <p className="submission-list-item-meta">
                      {request.studentRegNumber}
                      {request.isRejoin ? ' · Rejoin request for an unfinished attempt' : ''}
                      {` · ${formatDate(request.createdAt)}`}
                    </p>
                  </div>
                  <div className="panel-actions">
                    <button
                      type="button"
                      className="button button--primary button--sm"
                      disabled={processingJoinRequestId !== null || request.status !== 'pending'}
                      onClick={() => handleJoinRequestDecision(request, 'approve')}
                    >
                      {processingJoinRequestId === request.id ? 'Processing…' : 'Approve'}
                    </button>
                    <button
                      type="button"
                      className="button button--outline button--sm"
                      disabled={processingJoinRequestId !== null || request.status !== 'pending'}
                      onClick={() => handleJoinRequestDecision(request, 'reject')}
                    >
                      Reject
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <div className="submission-layout">
        <section className="panel-card panel-card--accent panel-card--full-height panel-card--overflow">
          <div className="panel-header">
            <div>
              <p className="panel-card__subtitle">Student Submissions</p>
            </div>
          </div>

          <div className="submission-list">
            <div className="submission-list__items">
              {submissions.length === 0 ? (
                <div className="submission-placeholder">
                  No submissions yet.
                </div>
              ) : (
                submissions.map((sub) => (
                  <div
                    key={sub.id}
                    onClick={() => {
                      setSelectedSubmission(sub);
                      setMarks(sub.marksAwarded || 0);
                      setTeacherNote(sub.teacherNote || '');
                    }}
                    className={`submission-list-item ${selectedSubmission?.id === sub.id ? 'submission-list-item--active' : ''}`}
                  >
                    <div className="panel-header">
                      <p className="submission-list-item-title">{sub.studentName} ({sub.studentRegNumber})</p>
                      <div className="panel-actions">
                        {getStatusBadge(sub)}
                        {sub.forensicsTimeline && sub.forensicsTimeline.some((e: any) => e.type === 'abnormal_paste' || e.severity === 'critical') && (
                          <span className="status-pill status-pill--left" style={{ background: '#fef2f2', color: '#b91c1c', borderColor: '#fca5a5' }} title="Rapid paste spike recorded">
                            ⚠️ Spikes
                          </span>
                        )}
                        {(sub.submissionFiles?.length || sub.submissionFileId) && (
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); handleDownloadPackage(sub); }}
                            disabled={packagingSubmissionId !== null}
                            title="Download answer booklet and uploaded file together"
                            className="button button--outline button--sm"
                            style={{ marginRight: '0.5rem' }}
                          >
                            <svg style={{ width: '1rem', height: '1rem' }} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                            {packagingSubmissionId === sub.id ? 'Preparing ZIP…' : 'Download ZIP'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); handleDownloadPdf(sub); }}
                          title="Download PDF"
                          className="button button--outline button--sm"
                        >
                          <svg style={{ width: '1rem', height: '1rem' }} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 3v12m0 0l4-4m-4 4l-4-4M21 21H3" /></svg>
                          Download
                        </button>
                      </div>
                    </div>
                    <p className="submission-list-item-meta">
                      {sub.submittedAt ? formatDate(sub.submittedAt) : 'In Progress'}
                      {sub.marksAwarded != null && ` · ${sub.marksAwarded} / ${totalPossibleMarks}`}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>

        <section className="panel-card panel-card--accent panel-card--full-height panel-card--overflow">
          {!selectedSubmission ? (
            <div className="submission-placeholder">
              <div className="submission-placeholder-icon">
                <svg style={{ width: '1.25rem', height: '1.25rem' }} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" /></svg>
              </div>
              <p className="panel-subtitle">Select a student from the list to view their submission and assign marks.</p>
            </div>
          ) : (
            <div className="panel-card--body-scroll">
              <div className="panel-header">
                <div>
                  <h3 className="panel-title">{selectedSubmission.studentName}</h3>
                  <p className="panel-subtitle">{selectedSubmission.studentRegNumber}</p>
                </div>
                <div className="panel-actions">
                  {(selectedSubmission.submissionFiles?.length || selectedSubmission.submissionFileId) && (
                    <button
                      type="button"
                      onClick={() => handleDownloadPackage(selectedSubmission)}
                      disabled={packagingSubmissionId !== null}
                      className="button button--outline button--sm"
                    >
                      <svg style={{ width: '1rem', height: '1rem' }} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                      {packagingSubmissionId === selectedSubmission.id ? 'Preparing ZIP…' : 'Download ZIP'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleDownloadPdf(selectedSubmission)}
                    className="button button--outline button--sm"
                  >
                    <svg style={{ width: '1rem', height: '1rem' }} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                    Download PDF
                  </button>
                  <div>
                    <p className="status-label">Submitted</p>
                    <p className="panel-subtitle">{selectedSubmission.submittedAt ? new Date(selectedSubmission.submittedAt).toLocaleString() : 'Not Finalized'}</p>
                  </div>
                </div>
              </div>
              {(selectedSubmission.submissionFiles?.length || selectedSubmission.submissionFileName) && (
                <p className="panel-subtitle" style={{ margin: '0.5rem 0 1rem' }}>
                  <strong>Attached files:</strong>{' '}
                  {selectedSubmission.submissionFiles?.length
                    ? selectedSubmission.submissionFiles.map((file) => file.fileName).join(', ')
                    : selectedSubmission.submissionFileName}
                </p>
              )}

              {/* View Selector Tabs: Answers vs Keystroke Forensics */}
              <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1.25rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.75rem' }}>
                <button
                  type="button"
                  onClick={() => setViewTab('answers')}
                  className={`dash-tab-btn ${viewTab === 'answers' ? 'active' : ''}`}
                  style={{
                    padding: '0.45rem 1rem',
                    fontSize: '0.84rem',
                    fontWeight: 600,
                    borderRadius: '8px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.45rem',
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                  }}
                >
                  <svg style={{ width: '1rem', height: '1rem' }} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                  <span>Examination Answers</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewTab('forensics')}
                  className={`dash-tab-btn ${viewTab === 'forensics' ? 'active' : ''}`}
                  style={{
                    padding: '0.45rem 1rem',
                    fontSize: '0.84rem',
                    fontWeight: 600,
                    borderRadius: '8px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.45rem',
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                  }}
                >
                  <svg style={{ width: '1rem', height: '1rem' }} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" /></svg>
                  <span>Visual Activity &amp; Forensics</span>
                  {selectedSubmission.forensicsTimeline && selectedSubmission.forensicsTimeline.some((e: any) => e.type === 'abnormal_paste' || e.severity === 'critical') && (
                    <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: '#ef4444', display: 'inline-block' }} />
                  )}
                </button>
              </div>

              {viewTab === 'forensics' ? (
                <ForensicsTimeline
                  events={selectedSubmission.forensicsTimeline}
                  studentName={selectedSubmission.studentName}
                  studentRegNumber={selectedSubmission.studentRegNumber}
                  submissionFileName={selectedSubmission.submissionFileName}
                  submissionFileSize={selectedSubmission.submissionFileSize}
                  answers={selectedSubmission.answers}
                  createdAt={selectedSubmission.createdAt ? String(selectedSubmission.createdAt) : null}
                  submittedAt={selectedSubmission.submittedAt ? String(selectedSubmission.submittedAt) : null}
                />
              ) : (
                <>
                  {selectedSubmission.answers?.freeform ? (
                    <div className="panel-card panel-card--accent essay-content" style={{ color: 'var(--color-text)', lineHeight: 1.7, fontSize: '0.95rem' }} dangerouslySetInnerHTML={{ __html: sanitizeHtml(selectedSubmission.answers.freeform) }} />
                  ) : (
                    questions.map((q, idx) => (
                      <div key={q.id} className="panel-card panel-card--accent">
                        <div className="panel-header" style={{ alignItems: 'flex-start' }}>
                          <div>
                            <p className="submission-list-item-title">Q{idx + 1}. {q.prompt}</p>
                          </div>
                          <span className="status-pill status-pill--muted">
                            {q.marks} Mark{q.marks !== 1 ? 's' : ''}
                          </span>
                        </div>
                        <div style={{ marginTop: '1rem', padding: '1rem', background: 'var(--color-bg)', borderRadius: '1rem', border: '1px solid var(--color-border)' }}>
                          <p className="status-label" style={{ marginBottom: '0.75rem' }}>Student's Answer</p>
                          {selectedSubmission.answers?.[q.id] ? (
                            q.type === 'long_answer'
                              ? <div className="essay-content" style={{ color: 'var(--color-text)', fontSize: '0.95rem', lineHeight: '1.7' }} dangerouslySetInnerHTML={{ __html: sanitizeHtml(selectedSubmission.answers[q.id]) }} />
                              : <p style={{ color: 'var(--color-text)', fontSize: '0.95rem', lineHeight: '1.7' }}>{selectedSubmission.answers[q.id]}</p>
                          ) : (
                            <p className="panel-subtitle">No answer provided.</p>
                          )}
                        </div>
                      </div>
                    ))
                  )}

                  <div className="panel-card panel-card--accent">
                    <form onSubmit={handleMarkSubmission} className="form-stack">
                      <div className="form-row form-row--2">
                        <div className="form-group">
                          <label className="form-label">Marks (Max {totalPossibleMarks})</label>
                          <input
                            type="number"
                            min={0}
                            max={totalPossibleMarks}
                            required
                            value={marks}
                            onChange={(e) => setMarks(parseInt(e.target.value) || 0)}
                            className="form-input"
                          />
                        </div>
                        <div className="form-group">
                          <label className="form-label" htmlFor="note">Teacher Note (Optional)</label>
                          <textarea
                            id="note"
                            className="form-input"
                            rows={2}
                            placeholder="Add feedback for the student..."
                            value={teacherNote}
                            onChange={(e) => setTeacherNote(e.target.value)}
                          />
                        </div>
                      </div>

                      <div className="panel-actions" style={{ justifyContent: 'flex-end' }}>
                        <button
                          type="submit"
                          disabled={isSaving || !selectedSubmission.isFinal}
                          className="button button--highlight button--sm"
                        >
                          {isSaving ? 'Saving...' : 'Save Marks'}
                        </button>
                      </div>

                      {!selectedSubmission.isFinal && (
                        <p className="form-status form-status--error" style={{ marginTop: '0.75rem' }}>
                          Warning: This exam is still in draft state. The student has not submitted it.
                        </p>
                      )}
                    </form>
                  </div>
                </>
              )}
            </div>
          )}
        </section>
      </div>
      <style>{`
        .essay-content p { margin: 0.5em 0; }
        .essay-content h1, .essay-content h2, .essay-content h3, .essay-content h4, .essay-content h5, .essay-content h6 { font-weight: 700; margin: 0.75em 0 0.5em 0; color: var(--color-navy); }
        .essay-content strong, .essay-content b { font-weight: 700; color: var(--color-navy); }
        .essay-content em, .essay-content i { font-style: italic; }
        .essay-content u { text-decoration: underline; }
        .essay-content ul, .essay-content ol { margin: 0.5em 0; padding-left: 2rem; }
        .essay-content li { margin: 0.25em 0; }
        .essay-content blockquote { margin: 0.5em 0; padding-left: 1rem; border-left: 3px solid var(--color-primary); color: var(--color-text-muted); }
        .essay-content code { background: var(--color-bg); padding: 0.2em 0.4em; border-radius: 4px; font-family: monospace; color: var(--color-primary); font-size: 0.88em; }
        .essay-content pre { background: var(--color-bg); border: 1px solid var(--color-border); padding: 1rem; border-radius: 8px; overflow-x: auto; white-space: pre-wrap; word-wrap: break-word; }
      `}</style>
    </div>
  );
}


