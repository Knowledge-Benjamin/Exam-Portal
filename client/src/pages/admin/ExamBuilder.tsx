import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { api } from '../../api';
import type { Question, QuestionType, Exam } from '../../types';
import { QUESTION_TYPE_LABELS } from '../../utils/constants';
import { ExamWorkspaceNav } from '../../components/admin/ExamWorkspaceNav';
import { ExamStepper } from '../../components/admin/ExamStepper';
import {
  IconUpload,
  IconFileText,
  IconChevronDown,
  IconChevronUp,
} from '../../components/ui/Icons';

export function ExamBuilder() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [exam, setExam] = useState<Exam | null>(null);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isUploading, setIsUploading] = useState(false);
  const [showAdvancedSebKey, setShowAdvancedSebKey] = useState(false);
  const [editingSebKey, setEditingSebKey] = useState(false);
  const [sebKeyInput, setSebKeyInput] = useState('');

  // New question form
  const [showForm, setShowForm] = useState(false);
  const [qType, setQType] = useState<QuestionType>('short_answer');
  const [qPrompt, setQPrompt] = useState('');
  const [qMarks, setQMarks] = useState(1);
  const [qOptions, setQOptions] = useState<string[]>(['', '']);

  useEffect(() => {
    fetchData();
  }, [id]);

  useEffect(() => {
    if (exam) setSebKeyInput(exam.sebConfigKey ?? '');
  }, [exam]);

  const fetchData = async () => {
    try {
      const [examRes, qRes] = await Promise.all([
        api.get(`/exams/${id}`),
        api.get(`/exams/${id}/questions`),
      ]);
      setExam(examRes.data.exam);
      setQuestions(qRes.data.questions);
    } catch (err: any) {
      alert('Failed to load builder data');
    } finally {
      setIsLoading(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Mobile browsers often classify PDFs as application/octet-stream, application/x-pdf, or empty mimetype
    const isPdf =
      file.type === 'application/pdf' ||
      file.type === 'application/x-pdf' ||
      file.type === 'binary/octet-stream' ||
      file.type === 'application/octet-stream' ||
      file.name.toLowerCase().endsWith('.pdf');

    if (!isPdf) {
      alert('Only PDF files are allowed (.pdf)');
      return;
    }

    if (file.size > 10 * 1024 * 1024) {
      alert('File must be smaller than 10MB');
      return;
    }

    setIsUploading(true);
    const formData = new FormData();
    formData.append('pdf', file);

    try {
      await api.post(`/exams/${id}/pdf`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      alert('Question paper uploaded successfully');
      fetchData();
    } catch (err: any) {
      alert(err.response?.data?.error || err.error || 'Failed to upload PDF');
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleAddQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const payload = {
        type: qType,
        prompt: qPrompt,
        marks: qMarks,
        options: qType === 'multiple_choice' ? qOptions.filter((o) => o.trim() !== '') : undefined,
      };

      const { data } = await api.post(`/exams/${id}/questions`, payload);
      setQuestions([...questions, data.question]);

      setQPrompt('');
      setQMarks(1);
      setQOptions(['', '']);
      setShowForm(false);
    } catch (err: any) {
      alert(err.error || 'Failed to add question');
    }
  };

  const handleDeleteQuestion = async (qId: string) => {
    if (!window.confirm('Delete this question?')) return;
    try {
      await api.delete(`/exams/${id}/questions/${qId}`);
      setQuestions(questions.filter((q) => q.id !== qId));
    } catch (err: any) {
      alert(err.error || 'Failed to delete question');
    }
  };

  if (isLoading) {
    return (
      <div className="dash-loading-container">
        <div className="spinner" />
        <p className="dash-loading-text">Loading builder...</p>
      </div>
    );
  }

  if (!exam) {
    return (
      <div className="settings-page">
        <div className="dash-empty-box">
          <h3 className="dash-empty-title">Exam Not Found</h3>
          <button
            type="button"
            className="button button--secondary"
            onClick={() => navigate('/dashboard')}
          >
            Back to Assessments
          </button>
        </div>
      </div>
    );
  }

  const isExamClosed = exam.status === 'closed';

  return (
    <div className="settings-page">
      <ExamWorkspaceNav
        examId={exam.id}
        title={exam.title}
        courseCode={exam.erpCourseCode || 'General'}
        status={exam.status}
        assessmentType={exam.assessmentType}
        actions={
          exam.status === 'draft' ? (
            <button
              type="button"
              className="button button--primary button--sm"
              onClick={() => navigate(`/dashboard/exams/${id}`)}
            >
              <span>Continue to Review &amp; Publish →</span>
            </button>
          ) : undefined
        }
      />

      {exam.status === 'draft' && <ExamStepper currentStep={2} examId={id} />}

      {exam.status === 'draft' && (
        <div style={{ display: 'flex', justifyContent: 'flex-start', marginBottom: '-0.25rem' }}>
          <button
            type="button"
            className="button button--ghost button--sm"
            onClick={() => navigate(`/dashboard/exams/${id}`)}
          >
            ← Edit Exam Setup
          </button>
        </div>
      )}

      {isExamClosed && (
        <div className="dash-alert dash-alert-error">
          <span>This exam is closed. Content modifications are disabled.</span>
        </div>
      )}

      {/* PDF Question Paper Card (when format is PDF) */}
      {exam.questionSource === 'pdf' && (
        <div className="card">
          <div className="card-header">
            <div>
              <h3 className="panel-heading">Question Paper (PDF)</h3>
              <p className="panel-subtitle">Students will see this document on their screen during the exam.</p>
            </div>
          </div>
          <div className="card-body">
            <input
              type="file"
              accept=".pdf,application/pdf"
              style={{ display: 'none' }}
              ref={fileInputRef}
              onChange={handleFileUpload}
              disabled={isExamClosed}
            />

            {exam.pdfPath ? (
              <div className="pdf-attached-box">
                <div className="pdf-attached-meta">
                  <div className="pdf-attached-icon">
                    <IconFileText size={24} />
                  </div>
                  <div>
                    <div className="pdf-attached-title">
                      <span>Question Paper Attached</span>
                      <span className="status-pill status-pill--success" style={{ marginLeft: '0.6rem' }}>
                        Ready
                      </span>
                    </div>
                    <div className="pdf-attached-path text-muted">
                      {exam.pdfPath.split('/').pop() || 'exam_paper.pdf'}
                    </div>
                  </div>
                </div>
                {!isExamClosed && (
                  <button
                    type="button"
                    className="button button--secondary button--sm"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isUploading}
                  >
                    <IconUpload size={14} />
                    <span>{isUploading ? 'Uploading...' : 'Replace PDF'}</span>
                  </button>
                )}
              </div>
            ) : (
              <div
                className="pdf-dropzone"
                onClick={() => !isUploading && !isExamClosed && fileInputRef.current?.click()}
                role="button"
                tabIndex={0}
              >
                <div className="pdf-dropzone-icon">
                  <IconUpload size={24} />
                </div>
                <div className="pdf-dropzone-title">
                  {isUploading ? 'Uploading PDF...' : 'Tap or click to select PDF Question Paper'}
                </div>
                <div className="pdf-dropzone-hint">
                  PDF documents only • Max 10MB
                </div>
                {!isExamClosed && (
                  <button
                    type="button"
                    className="button button--primary button--sm"
                    disabled={isUploading}
                    style={{ marginTop: '0.85rem', pointerEvents: 'none' }}
                  >
                    {isUploading ? 'Uploading...' : 'Choose PDF File'}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Questions List Card */}
      <div className="card">
        <div className="card-header">
          <div>
            <h3 className="panel-heading">Questions &amp; Response Fields</h3>
            <p className="panel-subtitle">
              {exam.questionSource === 'pdf'
                ? 'Add answer fields for students corresponding to the questions in your PDF.'
                : 'Build individual exam questions and answer options here.'}
            </p>
          </div>
          {!isExamClosed && !showForm && (
            <button type="button" className="button button--primary" onClick={() => setShowForm(true)}>
              + Add Question
            </button>
          )}
        </div>

        <div className="card-body">
          {showForm && !isExamClosed && (
            <form onSubmit={handleAddQuestion} className="card card-compact" style={{ marginBottom: '1.25rem' }}>
              <div className="card-body">
                <div className="form-grid">
                  <div className="form-group">
                    <label className="form-label" htmlFor="qType">
                      Question Type
                    </label>
                    <select
                      id="qType"
                      className="form-input"
                      value={qType}
                      onChange={(e) => setQType(e.target.value as QuestionType)}
                    >
                      <option value="short_answer">Short Answer</option>
                      <option value="long_answer">Long Answer</option>
                      <option value="multiple_choice">Multiple Choice</option>
                    </select>
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="qMarks">
                      Marks
                    </label>
                    <input
                      id="qMarks"
                      type="number"
                      min={1}
                      required
                      value={qMarks}
                      onChange={(e) => setQMarks(parseInt(e.target.value) || 1)}
                      className="form-input"
                    />
                  </div>
                </div>

                <div className="form-group">
                  <label className="form-label" htmlFor="qPrompt">
                    Prompt / Question Text
                  </label>
                  <textarea
                    id="qPrompt"
                    required
                    rows={3}
                    value={qPrompt}
                    onChange={(e) => setQPrompt(e.target.value)}
                    placeholder={exam.questionSource === 'pdf' ? 'e.g. Question 1 (a)' : 'Type your question here...'}
                    className="form-input"
                  />
                </div>

                {qType === 'multiple_choice' && (
                  <div className="form-group">
                    <label className="form-label">Options</label>
                    <div style={{ display: 'grid', gap: '0.75rem' }}>
                      {qOptions.map((opt, idx) => (
                        <div
                          key={idx}
                          style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem' }}
                        >
                          <input
                            value={opt}
                            onChange={(e) => {
                              const newOpts = [...qOptions];
                              newOpts[idx] = e.target.value;
                              setQOptions(newOpts);
                            }}
                            placeholder={`Option ${idx + 1}`}
                            required={idx < 2}
                            className="form-input"
                          />
                          <button
                            type="button"
                            onClick={() => setQOptions(qOptions.filter((_, i) => i !== idx))}
                            disabled={qOptions.length <= 2}
                            className="button button--ghost"
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="button button--outline"
                      style={{ marginTop: '0.5rem' }}
                      onClick={() => setQOptions([...qOptions, ''])}
                    >
                      + Add Option
                    </button>
                  </div>
                )}

                <div className="form-actions">
                  <button type="button" className="button button--secondary" onClick={() => setShowForm(false)}>
                    Cancel
                  </button>
                  <button type="submit" className="button button--highlight">
                    Save Question
                  </button>
                </div>
              </div>
            </form>
          )}

          <div style={{ display: 'grid', gap: '0.85rem' }}>
            {questions.length === 0 && !showForm ? (
              <div className="card card-compact" style={{ background: 'var(--color-bg)' }}>
                <div className="card-body" style={{ textAlign: 'center', padding: '2rem 1rem' }}>
                  <p className="text-muted" style={{ margin: 0 }}>
                    {exam.questionSource === 'pdf'
                      ? 'No answer fields added yet. Add questions matching your PDF question paper.'
                      : 'No questions added yet. Click "+ Add Question" to begin.'}
                  </p>
                </div>
              </div>
            ) : (
              questions.map((q, idx) => (
                <div key={q.id} className="card card-compact">
                  <div className="card-body" style={{ display: 'grid', gap: '0.75rem' }}>
                    <div style={{ display: 'grid', gap: '0.5rem' }}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
                        <span className="status-pill status-pill--highlight">Q{idx + 1}</span>
                        <span className="status-pill status-pill--muted">{QUESTION_TYPE_LABELS[q.type]}</span>
                        <span className="status-pill status-pill--info">{q.marks} mark{q.marks !== 1 ? 's' : ''}</span>
                      </div>
                      <p style={{ fontWeight: 600, color: 'var(--color-navy)', fontSize: '0.95rem', margin: 0 }}>{q.prompt}</p>
                      {q.type === 'multiple_choice' && q.options && (
                        <ul style={{ display: 'grid', gap: '0.4rem', paddingLeft: 0, margin: 0, listStyle: 'none' }}>
                          {q.options.map((opt, i) => (
                            <li key={i} style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', color: 'var(--color-text)', fontSize: '0.88rem' }}>
                              <span className="status-pill status-pill--muted">{String.fromCharCode(65 + i)}</span>
                              <span>{opt}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    {!isExamClosed && (
                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button type="button" className="button button--ghost button--sm" onClick={() => handleDeleteQuestion(q.id)}>
                          Delete
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Advanced SEB Config Key Section (Subtle / Collapsible) */}
      <div style={{ marginTop: '0.5rem' }}>
        <button
          type="button"
          onClick={() => setShowAdvancedSebKey(!showAdvancedSebKey)}
          className="button button--ghost button--sm"
          style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', color: 'var(--color-text-muted)' }}
        >
          {showAdvancedSebKey ? <IconChevronUp size={14} /> : <IconChevronDown size={14} />}
          <span>Advanced: SEB Config Key {exam.sebConfigKey ? '(Configured)' : '(Optional)'}</span>
        </button>

        {showAdvancedSebKey && (
          <div className="card" style={{ marginTop: '0.5rem' }}>
            <div className="card-header">
              <div>
                <h3 className="panel-heading">Safe Exam Browser Config Key</h3>
                <p className="panel-subtitle">For institutions with custom SEB profile hashes.</p>
              </div>
            </div>
            <div className="card-body">
              {!editingSebKey ? (
                <div>
                  {exam.sebConfigKey ? (
                    <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                      <div className="form-input" style={{ flex: 1, padding: '0.65rem 0.85rem', background: 'var(--color-bg)' }}>
                        {exam.sebConfigKey.substring(0, 16)}...
                      </div>
                      <button type="button" className="button button--outline button--sm" onClick={() => setEditingSebKey(true)}>
                        Update
                      </button>
                    </div>
                  ) : (
                    <button type="button" className="button button--secondary button--sm" onClick={() => setEditingSebKey(true)}>
                      Add Config Key
                    </button>
                  )}
                </div>
              ) : (
                <div className="form-stack">
                  <div className="form-group">
                    <label className="form-label" htmlFor="sebKey">
                      SEB Config Key
                    </label>
                    <input
                      id="sebKey"
                      type="text"
                      value={sebKeyInput}
                      onChange={(e) => setSebKeyInput(e.target.value)}
                      placeholder="Paste the SEB config key here..."
                      className="form-input"
                    />
                  </div>
                  <div className="form-actions">
                    <button
                      type="button"
                      className="button button--secondary button--sm"
                      onClick={() => {
                        setEditingSebKey(false);
                        setSebKeyInput(exam.sebConfigKey ?? '');
                      }}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="button button--highlight button--sm"
                      onClick={async () => {
                        try {
                          await api.patch(`/exams/${id}`, { sebConfigKey: sebKeyInput });
                          setExam((prev) => (prev ? { ...prev, sebConfigKey: sebKeyInput } : prev));
                          setEditingSebKey(false);
                          alert('SEB Config Key saved successfully');
                        } catch (err: any) {
                          alert(err.error || 'Failed to save SEB Config Key');
                        }
                      }}
                    >
                      Save Key
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Intuitive Bottom Action Bar */}
      <div className="builder-bottom-nav">
        <button
          type="button"
          className="button button--secondary"
          onClick={() => navigate('/dashboard')}
        >
          ← Assessments List
        </button>

        {exam.status === 'draft' ? (
          <button
            type="button"
            className="button button--primary"
            onClick={() => navigate(`/dashboard/exams/${id}`)}
          >
            <span>Continue to Review &amp; Publish →</span>
          </button>
        ) : (
          <button
            type="button"
            className="button button--primary"
            onClick={() => navigate(`/dashboard/exams/${id}`)}
          >
            <span>View Exam Overview →</span>
          </button>
        )}
      </div>
    </div>
  );
}
