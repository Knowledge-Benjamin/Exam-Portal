import { useState, useEffect, useRef, useCallback } from 'react';
import { Link, useParams } from 'react-router-dom';
import DOMPurify from 'dompurify';
import { zipSync } from 'fflate';
import { api } from '../../api';
import type { Exam, Submission, Question } from '../../types';
import { formatDateTimeCompact } from '../../utils/formatters';
import { useSubmissionStatus } from '../../hooks/useSubmissionStatus';
import { ExamWorkspaceNav } from '../../components/admin/ExamWorkspaceNav';
import { ForensicsTimeline } from '../../components/admin/ForensicsTimeline';
import {
  IconActivity,
  IconAlert,
  IconCheck,
  IconClipboard,
  IconDownload,
  IconFileText,
  IconRefresh,
  IconX,
} from '../../components/ui/Icons';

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
    ALLOWED_TAGS: ['b', 'i', 'em', 'strong', 'u', 'mark', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'br', 'code', 'pre', 'div'],
    ALLOWED_ATTR: ['data-pasted'],
    KEEP_CONTENT: true,
  });
};

function getPastedTextSegments(
  answer: string,
  answerId: string,
  events: Submission['forensicsTimeline'],
): Array<{ text: string; pasted: boolean }> {
  const ranges = (events ?? [])
    .filter((event) =>
      event?.type === 'clipboard_paste'
      && event.metadata?.answerId === answerId
      && event.metadata?.wasBlocked !== true
      && typeof event.metadata?.clipboardText === 'string'
      && event.metadata.clipboardText.length > 0,
    )
    .map((event) => {
      const pastedText = event.metadata.clipboardText as string;
      const expectedStart = Number.isInteger(event.metadata.answerStart)
        ? event.metadata.answerStart as number
        : 0;
      let start = answer.indexOf(pastedText);
      while (start >= 0) {
        const nextStart = answer.indexOf(pastedText, start + 1);
        if (nextStart < 0 || Math.abs(nextStart - expectedStart) <= Math.abs(start - expectedStart)) break;
        start = nextStart;
      }
      return start < 0 ? null : { start, end: start + pastedText.length };
    })
    .filter((range): range is { start: number; end: number } => range !== null)
    .sort((a, b) => a.start - b.start);

  const mergedRanges = ranges.reduce<Array<{ start: number; end: number }>>((merged, range) => {
    const previous = merged[merged.length - 1];
    if (previous && range.start <= previous.end) {
      previous.end = Math.max(previous.end, range.end);
    } else {
      merged.push({ ...range });
    }
    return merged;
  }, []);

  const segments: Array<{ text: string; pasted: boolean }> = [];
  let cursor = 0;
  for (const range of mergedRanges) {
    if (cursor < range.start) segments.push({ text: answer.slice(cursor, range.start), pasted: false });
    segments.push({ text: answer.slice(range.start, range.end), pasted: true });
    cursor = range.end;
  }
  if (cursor < answer.length) segments.push({ text: answer.slice(cursor), pasted: false });
  return segments.length > 0 ? segments : [{ text: answer, pasted: false }];
}

function renderPlainAnswerHtml(answer: string, answerId: string, events: Submission['forensicsTimeline']): string {
  return getPastedTextSegments(answer, answerId, events)
    .map(({ text, pasted }) => pasted
      ? `<mark data-pasted="true">${escapeHtml(text)}</mark>`
      : escapeHtml(text))
    .join('')
    .replace(/\n/g, '<br>');
}

function formatSubmissionTime(value?: string | null): string {
  if (!value) return 'Time unavailable';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Time unavailable' : formatDateTimeCompact(date.toISOString());
}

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
  const [joinRequestsLoading, setJoinRequestsLoading] = useState(true);
  const [processingJoinRequestId, setProcessingJoinRequestId] = useState<string | null>(null);
  const [packagingSubmissionId, setPackagingSubmissionId] = useState<string | null>(null);
  const [reopeningSubmissionId, setReopeningSubmissionId] = useState<string | null>(null);
  const [submissionSearch, setSubmissionSearch] = useState('');
  const [submissionFilter, setSubmissionFilter] = useState<'all' | 'needs-marking' | 'marked' | 'in-progress'>('all');

  const refreshJoinRequestsRef = useRef<() => void>(() => {});
  const joinRequestsRefreshInProgressRef = useRef(false);
  const joinRequestsRefreshPendingRef = useRef(false);
  // Track real-time submission status (active, left, submitted)
  const submissionStatusMap = useSubmissionStatus(id, () => refreshJoinRequestsRef.current());
  const finalizedStatusIdsRef = useRef<Set<string>>(new Set());

  const fetchJoinRequests = async (showLoading = false) => {
    if (joinRequestsRefreshInProgressRef.current) {
      joinRequestsRefreshPendingRef.current = true;
      return;
    }
    joinRequestsRefreshInProgressRef.current = true;
    if (showLoading) setJoinRequestsLoading(true);
    try {
      do {
        joinRequestsRefreshPendingRef.current = false;
        try {
          const { data } = await api.get(`/exams/${id}/join-requests`);
          setJoinRequests(data.requests);
          setJoinRequestError('');
        } catch (err: unknown) {
          const response = typeof err === 'object' && err !== null && 'response' in err ? err.response : null;
          const responseData = typeof response === 'object' && response !== null && 'data' in response
            ? response.data
            : null;
          const responseError = typeof responseData === 'object' && responseData !== null && 'error' in responseData
            && typeof responseData.error === 'string'
            ? responseData.error
            : null;
          const directError = typeof err === 'object' && err !== null && 'error' in err && typeof err.error === 'string'
            ? err.error
            : null;
          const directMessage = typeof err === 'object' && err !== null && 'message' in err && typeof err.message === 'string'
            ? err.message
            : null;
          const message = responseError || directError || directMessage || 'Unable to load candidate join requests.';
          const routeMissing = typeof message === 'string'
            && message.includes('Route GET')
            && message.includes('/join-requests');
          setJoinRequestError(routeMissing
            ? 'The exam server is outdated: its candidate approval endpoint is missing. Ask the administrator to redeploy the latest server before using manual approval.'
            : `Unable to load candidate join requests: ${message}`);
        }
      } while (joinRequestsRefreshPendingRef.current);
    } finally {
      joinRequestsRefreshInProgressRef.current = false;
      setJoinRequestsLoading(false);
    }
  };

  refreshJoinRequestsRef.current = () => {
    void fetchJoinRequests();
  };

  useEffect(() => {
    void fetchJoinRequests(true);
  }, [id]);

  const fetchData = useCallback(async () => {
    try {
      const [examRes, qRes, subRes] = await Promise.all([
        api.get(`/exams/${id}`),
        api.get(`/exams/${id}/questions`),
        api.get(`/submissions/${id}`),
      ]);
      setExam(examRes.data.exam);
      setQuestions(qRes.data.questions);
      const loadedSubmissions: Submission[] = subRes.data.submissions;
      setSubmissions(loadedSubmissions);
      setSelectedSubmission((current) => current
        ? loadedSubmissions.find((submission) => submission.id === current.id) ?? current
        : null);
    } catch (err: any) {
      setError('Failed to load submissions data');
    } finally {
      setIsLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  useEffect(() => {
    const newlyFinalized = Object.entries(submissionStatusMap).some(([submissionId, status]) => {
      if (status !== 'submitted' && status !== 'auto_submitted') return false;
      if (finalizedStatusIdsRef.current.has(submissionId)) return false;
      finalizedStatusIdsRef.current.add(submissionId);
      return true;
    });
    if (newlyFinalized) void fetchData();
  }, [fetchData, submissionStatusMap]);

  const totalPossibleMarks = questions.reduce((sum, q) => sum + q.marks, 0);
  const canResumeAttempts = Boolean(exam
    && exam.status === 'active'
    && Date.now() <= new Date(exam.endTime).getTime() + exam.windowBufferMinutes * 60 * 1000);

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

  const handleReopenForcedSubmission = async (submission: Submission) => {
    if (!window.confirm(
      `Reopen ${submission.studentName}'s timer-forced submission?\n\nTheir saved answers and uploaded files will be kept. They must rejoin and request approval, and will continue against the exam's existing deadline; this does not add time.`,
    )) return;

    setReopeningSubmissionId(submission.id);
    try {
      const { data } = await api.post(`/submissions/${submission.id}/reopen`, {});
      setSubmissions((current) =>
        current.map((item) => item.id === submission.id ? { ...item, ...data.submission } : item),
      );
      setSelectedSubmission((current) =>
        current?.id === submission.id ? { ...current, ...data.submission } : current,
      );
      alert('Attempt reopened. The student can rejoin and request approval to continue.');
    } catch (err: any) {
      alert(err.response?.data?.error || err.error || 'Could not reopen this submission. Check that the exam is still active and its deadline has not passed.');
    } finally {
      setReopeningSubmissionId(null);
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
    const hasValidSubmittedAt = submittedAt && !Number.isNaN(submittedAt.getTime());
    const submissionTime = hasValidSubmittedAt
      ? `${sub.forcedSubmit ? 'Automatically submitted by timer at ' : 'Submitted at '}${submittedAt.toLocaleString(undefined, {
        day: '2-digit',
        month: 'long',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
      }`
      : sub.isFinal
        ? sub.forcedSubmit
          ? 'Automatically submitted by timer (submission time unavailable)'
          : 'Submitted (submission time unavailable)'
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
        const ansHtml = q.type === 'long_answer'
          ? sanitizeHtml(String(ansRaw))
          : sanitizeHtml(renderPlainAnswerHtml(String(ansRaw), q.id, sub.forensicsTimeline));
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
      .answer-content mark[data-pasted="true"] {
        background: #fef08a;
        color: inherit;
        border-radius: 1mm;
        padding: 0 0.5mm;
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

  const isFinalized = (submission: Submission) =>
    submission.isFinal
    || submissionStatusMap[submission.id] === 'submitted'
    || submissionStatusMap[submission.id] === 'auto_submitted';
  const finalizedCount = submissions.filter(isFinalized).length;
  const needsMarkingCount = submissions.filter((submission) =>
    isFinalized(submission) && submission.marksAwarded == null,
  ).length;
  const markedCount = submissions.filter((submission) => submission.marksAwarded != null).length;
  const inProgressCount = submissions.length - finalizedCount;
  const searchTerm = submissionSearch.trim().toLowerCase();
  const visibleSubmissions = submissions.filter((submission) => {
    if (submissionFilter === 'needs-marking' && (!isFinalized(submission) || submission.marksAwarded != null)) return false;
    if (submissionFilter === 'marked' && submission.marksAwarded == null) return false;
    if (submissionFilter === 'in-progress' && isFinalized(submission)) return false;
    return !searchTerm || `${submission.studentName} ${submission.studentRegNumber}`.toLowerCase().includes(searchTerm);
  });

  if (isLoading) return (
    <div className="page-content submission-placeholder submission-review__loading" style={{ minHeight: '24rem' }}>
      <div className="submission-list-item-title" style={{ width: '18rem', height: '1.25rem', background: 'var(--color-border)', marginBottom: '1.25rem' }} />
      <div className="submission-layout" style={{ minHeight: '16rem' }}>
        <div className="panel-card panel-card--accent" style={{ minHeight: '100%' }} />
        <div className="panel-card panel-card--accent" style={{ minHeight: '100%' }} />
      </div>
    </div>
  );
  if (!exam) return <div className="submission-placeholder panel-card panel-card--danger">Exam not found</div>;

  const getStatusBadge = (sub: Submission) => {
    const realtimeStatus = submissionStatusMap[sub.id];
    
    // If submission is finalized, show marking status
    if (isFinalized(sub)) {
      if (sub.forcedSubmit || realtimeStatus === 'auto_submitted') {
        return <span className="status-pill status-pill--warning">Auto-submitted · Time</span>;
      }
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
    <div className="settings-page submission-review page-animate">
      <ExamWorkspaceNav
        examId={exam.id}
        title={exam.title}
        courseCode={exam.erpCourseCode || 'General'}
        status={exam.status}
        assessmentType={exam.assessmentType}
        submittedCount={finalizedCount}
        actions={
          <div className="dash-assessment-pill" style={{ fontSize: '0.78rem', padding: '0.4rem 0.85rem' }}>
            Total Marks: <strong style={{ marginLeft: '4px', color: 'var(--color-navy)' }}>{totalPossibleMarks}</strong>
          </div>
        }
      />

      <div className="submission-review__summary" aria-label="Submission summary">
        <div className="submission-review__summary-card">
          <IconFileText size={17} />
          <span><strong>{finalizedCount}</strong><small>Submitted</small></span>
        </div>
        <div className="submission-review__summary-card">
          <IconClipboard size={17} />
          <span><strong>{needsMarkingCount}</strong><small>Needs marking</small></span>
        </div>
        <div className="submission-review__summary-card">
          <IconCheck size={17} />
          <span><strong>{markedCount}</strong><small>Marked</small></span>
        </div>
        <div className="submission-review__summary-card">
          <IconActivity size={17} />
          <span><strong>{inProgressCount}</strong><small>In progress</small></span>
        </div>
      </div>

      {error && (
        <div className="panel-card panel-card--danger" role="alert">
          {error}
        </div>
      )}

      <section className="panel-card panel-card--accent submission-review__requests">
        <div className="panel-header">
          <div>
            <p className="panel-card__subtitle">Candidate access requests</p>
            <p className="submission-review__section-note">
              Verify each candidate’s identification in person before approving.
            </p>
          </div>
          <div className="panel-actions">
            <button
              type="button"
              className="button button--outline button--sm"
              onClick={() => {
                void fetchJoinRequests(true);
              }}
              disabled={joinRequestsLoading}
              aria-label="Refresh candidate access requests"
            >
              <IconRefresh size={15} />
              Refresh
            </button>
            <Link to="/dashboard/operations" className="button button--outline button--sm">
              All exam requests
            </Link>
            <span className="status-pill status-pill--idle">
              {joinRequestError
                ? 'Unavailable'
                : joinRequestsLoading
                  ? 'Loading…'
                  : `${joinRequests.filter((request) => request.status === 'pending').length} pending`}
            </span>
          </div>
        </div>
        {joinRequestError ? (
          <div className="submission-review__request-state submission-review__request-state--error" role="alert">
            <IconAlert size={18} />
            <div><strong>Could not load access requests</strong><span>{joinRequestError}</span></div>
            <button
              type="button"
              className="button button--outline button--sm"
              onClick={() => {
                void fetchJoinRequests(true);
              }}
              disabled={joinRequestsLoading}
            >
              {joinRequestsLoading ? 'Retrying…' : 'Retry'}
            </button>
          </div>
        ) : joinRequestsLoading ? (
          <div className="submission-review__request-state">
            <span className="submission-review__spinner" aria-hidden="true" />
            <span>Loading candidate access requests…</span>
          </div>
        ) : joinRequests.length === 0 ? (
          <div className="submission-review__request-state">
            <IconCheck size={18} />
            <div><strong>No pending access requests</strong><span>New requests from students will appear here.</span></div>
          </div>
        ) : (
          <div className="submission-review__request-list">
            {joinRequests.map((request) => (
              <article key={request.id} className="submission-review__request">
                <div className="submission-review__request-identity">
                  <strong>{request.studentName}</strong>
                  <span>{request.studentRegNumber}</span>
                </div>
                <div className="submission-review__request-context">
                  {request.isRejoin
                    ? <span className="status-pill status-pill--info">Rejoin · unfinished attempt</span>
                    : <span className="status-pill status-pill--muted">New access</span>}
                  <time dateTime={request.createdAt}>Requested {formatSubmissionTime(request.createdAt)}</time>
                </div>
                <div className="submission-review__request-actions">
                  {request.status === 'approving' ? (
                    <span className="status-pill status-pill--working">Approval in progress</span>
                  ) : (
                    <>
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
                      <IconX size={14} />
                      Reject
                    </button>
                    </>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <div className="submission-layout submission-review__workspace">
        <section className="panel-card panel-card--accent panel-card--full-height panel-card--overflow submission-review__candidate-panel">
          <div className="panel-header submission-review__section-header">
            <div>
              <p className="panel-card__subtitle">Student submissions</p>
              <p className="submission-review__section-note">
                {submissions.length} candidate{submissions.length === 1 ? '' : 's'} in this exam
              </p>
            </div>
            <span className="status-pill status-pill--muted">{visibleSubmissions.length} shown</span>
          </div>

          <div className="submission-review__list-tools">
            <label className="submission-review__search">
              <span className="visually-hidden">Search candidates</span>
              <input
                type="search"
                value={submissionSearch}
                onChange={(event) => setSubmissionSearch(event.target.value)}
                placeholder="Search name or registration"
              />
            </label>
            <div className="submission-review__filters" role="group" aria-label="Filter submissions">
              {([
                ['all', 'All'],
                ['needs-marking', 'Needs marking'],
                ['marked', 'Marked'],
                ['in-progress', 'In progress'],
              ] as const).map(([filter, label]) => (
                <button
                  type="button"
                  key={filter}
                  className={submissionFilter === filter ? 'is-active' : ''}
                  aria-pressed={submissionFilter === filter}
                  onClick={() => setSubmissionFilter(filter)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="submission-review__candidate-list">
            {visibleSubmissions.length === 0 ? (
              <div className="submission-review__list-empty">
                <IconFileText size={22} />
                <strong>
                  {submissions.length === 0
                    ? 'No submissions yet'
                    : searchTerm
                      ? 'No matching candidates'
                      : 'No candidates in this filter'}
                </strong>
                <span>
                  {submissions.length === 0
                    ? 'Student attempts will appear here when they join the exam.'
                    : 'Try another filter or search term.'}
                </span>
              </div>
            ) : visibleSubmissions.map((sub) => {
              const hasForensicFlag = sub.forensicsTimeline?.some(
                (event) => event.type === 'abnormal_paste' || event.severity === 'critical',
              );
              const submittedAt = sub.submittedAt
                ? formatSubmissionTime(sub.submittedAt)
                : isFinalized(sub)
                  ? sub.forcedSubmit
                    ? 'Auto-submitted · time unavailable'
                    : 'Submitted · time unavailable'
                  : 'In progress';
              const hasAttachments = Boolean(sub.submissionFiles?.length || sub.submissionFileId);

              return (
                <article
                  key={sub.id}
                  className={`submission-review__candidate ${selectedSubmission?.id === sub.id ? 'is-selected' : ''}`}
                >
                  <button
                    type="button"
                    className="submission-review__candidate-select"
                    onClick={() => {
                      setSelectedSubmission(sub);
                      setMarks(sub.marksAwarded || 0);
                      setTeacherNote(sub.teacherNote || '');
                    }}
                    aria-pressed={selectedSubmission?.id === sub.id}
                  >
                    <span className="submission-review__candidate-name">{sub.studentName}</span>
                    <span className="submission-review__candidate-reg">{sub.studentRegNumber}</span>
                  </button>
                  <div className="submission-review__candidate-meta">
                    {getStatusBadge(sub)}
                    {hasForensicFlag && (
                      <span className="status-pill status-pill--warning" title="Review recorded rapid paste activity">Activity flag</span>
                    )}
                    <time dateTime={sub.submittedAt || undefined}>{submittedAt}</time>
                    {sub.marksAwarded != null && (
                      <span className="submission-review__candidate-marks">{sub.marksAwarded} / {totalPossibleMarks}</span>
                    )}
                  </div>
                  <div className="submission-review__candidate-actions">
                    {hasAttachments && (
                      <button
                        type="button"
                        className="button button--outline button--sm"
                        onClick={() => void handleDownloadPackage(sub)}
                        disabled={packagingSubmissionId !== null}
                        aria-label={`Download answer and attachments for ${sub.studentName}`}
                        title={packagingSubmissionId === sub.id ? 'Preparing ZIP…' : 'Download answer and attachments'}
                      >
                        <IconDownload size={15} />
                        <span>{packagingSubmissionId === sub.id ? 'Preparing…' : 'ZIP'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="button button--outline button--sm"
                      onClick={() => void handleDownloadPdf(sub)}
                      aria-label={`Download answer PDF for ${sub.studentName}`}
                      title="Download answer PDF"
                    >
                      <IconDownload size={15} />
                      <span>PDF</span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        <section className="panel-card panel-card--accent panel-card--full-height panel-card--overflow submission-review__detail-panel">
          {!selectedSubmission ? (
            <div className="submission-review__detail-empty">
              <span className="submission-review__detail-empty-icon"><IconFileText size={22} /></span>
              <strong>Select a candidate</strong>
              <span>Choose a student from the list to review answers, activity, and marks.</span>
            </div>
          ) : (
            <div className="panel-card--body-scroll submission-review__detail">
              <div className="panel-header submission-review__detail-header">
                <div>
                  <h3 className="panel-title">{selectedSubmission.studentName}</h3>
                  <p className="panel-subtitle">{selectedSubmission.studentRegNumber}</p>
                  <div className="submission-review__detail-status">
                    {getStatusBadge(selectedSubmission)}
                    <span>
                      {selectedSubmission.submittedAt
                        ? `Submitted ${formatSubmissionTime(selectedSubmission.submittedAt)}`
                        : selectedSubmission.isFinal
                          ? selectedSubmission.forcedSubmit
                            ? 'Auto-submitted · time unavailable'
                            : 'Submitted · time unavailable'
                          : 'Attempt not finalized'}
                    </span>
                  </div>
                </div>
                <div className="panel-actions submission-review__detail-actions">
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
                  {selectedSubmission.isFinal
                    && selectedSubmission.forcedSubmit
                    && selectedSubmission.marksAwarded == null && (
                    <button
                      type="button"
                      onClick={() => void handleReopenForcedSubmission(selectedSubmission)}
                      disabled={reopeningSubmissionId !== null || !canResumeAttempts}
                      title={canResumeAttempts
                        ? 'Reopen this timer-forced attempt without deleting saved answers or files'
                        : 'The exam must still be within its active submission window to reopen an attempt'}
                      className="button button--outline button--sm"
                    >
                      {reopeningSubmissionId === selectedSubmission.id ? 'Reopening…' : 'Reopen attempt'}
                    </button>
                  )}
                </div>
              </div>
              {(selectedSubmission.submissionFiles?.length || selectedSubmission.submissionFileName) && (
                <p className="submission-review__attachments">
                  <strong>Attached files:</strong>{' '}
                  {selectedSubmission.submissionFiles?.length
                    ? selectedSubmission.submissionFiles.map((file) => file.fileName).join(', ')
                    : selectedSubmission.submissionFileName}
                </p>
              )}

              {/* View Selector Tabs: Answers vs Keystroke Forensics */}
              <div className="submission-review__tabs" role="tablist" aria-label="Submission review sections">
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewTab === 'answers'}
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
                  role="tab"
                  aria-selected={viewTab === 'forensics'}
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
                  answers={selectedSubmission.answers}
                />
              ) : (
                <>
                  {selectedSubmission.answers?.freeform ? (
                    <div className="panel-card panel-card--accent essay-content submission-review__freeform" dangerouslySetInnerHTML={{ __html: sanitizeHtml(selectedSubmission.answers.freeform) }} />
                  ) : questions.length > 0 ? (
                    questions.map((q, idx) => (
                      <div key={q.id} className="panel-card panel-card--accent">
                        <div className="panel-header submission-review__question-header">
                          <div>
                            <p className="submission-list-item-title">Q{idx + 1}. {q.prompt}</p>
                          </div>
                          <span className="status-pill status-pill--muted">
                            {q.marks} Mark{q.marks !== 1 ? 's' : ''}
                          </span>
                        </div>
                        <div className="submission-review__answer-box">
                          <p className="status-label">Student's Answer</p>
                          {selectedSubmission.answers?.[q.id] ? (
                            q.type === 'long_answer'
                              ? <div className="essay-content" dangerouslySetInnerHTML={{ __html: sanitizeHtml(selectedSubmission.answers[q.id]) }} />
                              : <p className="submission-review__answer-text">
                                {getPastedTextSegments(
                                  selectedSubmission.answers[q.id],
                                  q.id,
                                  selectedSubmission.forensicsTimeline,
                                ).map((segment, segmentIndex) => segment.pasted
                                  ? <mark key={segmentIndex} data-pasted="true">{segment.text}</mark>
                                  : <span key={segmentIndex}>{segment.text}</span>)}
                              </p>
                          ) : (
                            <p className="panel-subtitle">No answer provided.</p>
                          )}
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="submission-review__list-empty">
                      <IconFileText size={22} />
                      <strong>No answer content</strong>
                      <span>There are no questions or written answers to display for this attempt.</span>
                    </div>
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
        .essay-content mark[data-pasted="true"] { background: #fef08a; color: inherit; border-radius: 0.2rem; padding: 0 0.1rem; }
        .essay-content ul, .essay-content ol { margin: 0.5em 0; padding-left: 2rem; }
        .essay-content li { margin: 0.25em 0; }
        .essay-content blockquote { margin: 0.5em 0; padding-left: 1rem; border-left: 3px solid var(--color-primary); color: var(--color-text-muted); }
        .essay-content code { background: var(--color-bg); padding: 0.2em 0.4em; border-radius: 4px; font-family: monospace; color: var(--color-primary); font-size: 0.88em; }
        .essay-content pre { background: var(--color-bg); border: 1px solid var(--color-border); padding: 1rem; border-radius: 8px; overflow-x: auto; white-space: pre-wrap; word-wrap: break-word; }
      `}</style>
    </div>
  );
}


