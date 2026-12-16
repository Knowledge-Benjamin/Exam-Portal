import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { api } from '../../api';
import type { ExamWithGateUrl, SebSettings } from '../../types';
import { formatDateTimeCompact, formatDuration, toDatetimeLocal } from '../../utils/formatters';
import { SebSettingsConfig } from '../../components/admin/SebSettingsConfig';
import { ExamWorkspaceNav } from '../../components/admin/ExamWorkspaceNav';
import { ExamStepper } from '../../components/admin/ExamStepper';
import {
  IconCheck,
  IconChevronDown,
  IconChevronUp,
  IconDownload,
  IconEdit,
  IconLock,
  IconMonitor,
  IconRefresh,
} from '../../components/ui/Icons';

export function ExamDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [exam, setExam] = useState<ExamWithGateUrl | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');
  const [isPublishing, setIsPublishing] = useState(false);
  const [isRepublishing, setIsRepublishing] = useState(false);
  const [isRegenerating, setIsRegenerating] = useState(false);
  const [isSyncingErp, setIsSyncingErp] = useState(false);
  const [showAdvancedSeb, setShowAdvancedSeb] = useState(false);
  const [editingSebSettings, setEditingSebSettings] = useState(false);
  const [sebSettingsInput, setSebSettingsInput] = useState<SebSettings>({});
  const [isSavingSebSettings, setIsSavingSebSettings] = useState(false);
  const [fileUploadInput, setFileUploadInput] = useState(false);

  // Exam details inline edit state
  const [editingDetails, setEditingDetails] = useState(false);
  const [detailsForm, setDetailsForm] = useState({
    title: '',
    description: '',
    startTime: '',
    durationMinutes: 60,
    windowBufferMinutes: 5,
    assessmentType: 'final_exam' as 'final_exam' | 'coursework',
    weightPercentage: 60,
  });
  const [isSavingDetails, setIsSavingDetails] = useState(false);
  const [detailsSaveError, setDetailsSaveError] = useState('');

  const [stats, setStats] = useState<{
    totalJoined: number;
    totalSubmitted: number;
    totalForced: number;
    totalNotSubmitted: number;
  } | null>(null);

  useEffect(() => {
    fetchExam();
    fetchStats();
  }, [id]);

  // Populate details form whenever exam data loads/reloads
  useEffect(() => {
    if (exam) {
      setDetailsForm({
        title: exam.title,
        description: exam.description || '',
        startTime: toDatetimeLocal(exam.startTime),
        durationMinutes: exam.durationMinutes,
        windowBufferMinutes: exam.windowBufferMinutes ?? 5,
        assessmentType: (exam.assessmentType as 'final_exam' | 'coursework') || 'final_exam',
        weightPercentage: Number(exam.weightPercentage) || 60,
      });
    }
  }, [exam]);

  const fetchExam = async () => {
    try {
      const examRes = await api.get(`/exams/${id}`);
      setExam(examRes.data.exam);
      setFileUploadInput(examRes.data.exam.allowFileUpload ?? false);
      setSebSettingsInput(examRes.data.exam.sebSettings ?? {});
    } catch (err: any) {
      setError(err.error || 'Failed to load exam details');
    } finally {
      setIsLoading(false);
    }
  };

  const fetchStats = async () => {
    try {
      const statsRes = await api.get(`/exams/${id}/stats`);
      setStats(statsRes.data);
    } catch (err: any) {
      console.error('Failed to load stats:', err);
    }
  };

  const handleSaveDetails = async () => {
    setIsSavingDetails(true);
    setDetailsSaveError('');
    try {
      const res = await api.patch(`/exams/${id}`, {
        ...detailsForm,
        startTime: new Date(detailsForm.startTime).toISOString(),
      });
      setExam((prev) => (prev ? { ...prev, ...res.data.exam } : prev));
      setEditingDetails(false);
    } catch (err: any) {
      setDetailsSaveError(err.error || 'Failed to save exam details');
    } finally {
      setIsSavingDetails(false);
    }
  };

  const handlePublish = async () => {
    if (!window.confirm('Publish this exam to the Multitech Student Portal?')) {
      return;
    }

    setIsPublishing(true);
    try {
      const { data } = await api.post(`/exams/${id}/publish`);
      setExam({ ...data.exam, sebGateUrl: data.sebGateUrl });
      alert(data.message || 'Exam successfully published!');
    } catch (err: any) {
      alert(err.error || 'Failed to publish exam');
    } finally {
      setIsPublishing(false);
    }
  };

  const handleSyncErp = async () => {
    setIsSyncingErp(true);
    try {
      const res = await api.post(`/exams/${id}/generate-seb`);
      const msg = res.data?.message || 'SEB configuration pushed to Multitech Student Portal!';
      alert(msg);
    } catch (err: any) {
      alert(err.error || 'Failed to sync with Multitech ERP.');
    } finally {
      setIsSyncingErp(false);
    }
  };

  const handleDownloadSeb = async () => {
    try {
      const { data } = await api.post(`/exams/${id}/generate-seb`);
      if (data.sebFileBase64) {
        const byteCharacters = atob(data.sebFileBase64);
        const byteNumbers = new Array(byteCharacters.length);
        for (let i = 0; i < byteCharacters.length; i++) {
          byteNumbers[i] = byteCharacters.charCodeAt(i);
        }
        const byteArray = new Uint8Array(byteNumbers);
        const blob = new Blob([byteArray], { type: 'application/x-safeexambrowser' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${exam?.erpCourseCode || 'Exam'}_Assessment.seb`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
      }
    } catch (err: any) {
      alert('Failed to download .seb file');
    }
  };

  const handleClose = async () => {
    if (!window.confirm('Are you sure you want to close this exam?')) return;
    try {
      const { data } = await api.post(`/exams/${id}/close`);
      setExam(data.exam);
    } catch (err: any) {
      alert(err.error || 'Failed to close exam');
    }
  };

  const handleRepublish = async () => {
    if (!window.confirm('Republish this exam?')) return;
    setIsRepublishing(true);
    try {
      const { data } = await api.post(`/exams/${id}/republish`);
      setExam(data.exam);
    } catch (err: any) {
      alert(err.error || 'Failed to republish exam');
    } finally {
      setIsRepublishing(false);
    }
  };

  const handleRegenerateToken = async () => {
    if (
      !window.confirm(
        'Regenerate SEB security token? Students must re-download their .seb configuration file.',
      )
    )
      return;
    setIsRegenerating(true);
    try {
      const { data } = await api.post(`/exams/${id}/regenerate-token`);
      setExam((prev) =>
        prev ? { ...prev, sebGateUrl: data.sebGateUrl, sebExamToken: data.sebExamToken } : prev,
      );
      alert('Token regenerated successfully.');
    } catch (err: any) {
      alert(err.error || 'Failed to regenerate token');
    } finally {
      setIsRegenerating(false);
    }
  };

  const handleSaveSebSettings = async () => {
    setIsSavingSebSettings(true);
    try {
      const res = await api.patch(`/exams/${id}`, {
        sebSettings: sebSettingsInput,
        allowFileUpload: fileUploadInput,
      });
      setExam((prev) => (prev ? { ...prev, ...res.data.exam } : prev));
      setEditingSebSettings(false);
      if (res.data.sebSynced) {
        alert(
          'Settings saved and .seb configuration updated. Students joining should use the newly generated .seb file.',
        );
      } else {
        alert('SEB settings saved successfully.');
      }
    } catch (err: any) {
      alert(err.error || 'Failed to save SEB settings');
    } finally {
      setIsSavingSebSettings(false);
    }
  };

  if (isLoading) {
    return (
      <div className="dash-loading-container">
        <div className="spinner" />
        <p className="dash-loading-text">Loading assessment details...</p>
      </div>
    );
  }

  if (!exam) {
    return (
      <div className="settings-page">
        <div className="dash-empty-box">
          <h3 className="dash-empty-title">Assessment Not Found</h3>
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

  const canRepublish = exam.status === 'closed' && ((exam as any).remainingRepublishes ?? 1) > 0;

  const backendOrigin = import.meta.env.VITE_API_URL
    ? String(import.meta.env.VITE_API_URL).replace(/\/api\/?$/, '')
    : window.location.origin;

  const sebGateUrl =
    exam.sebGateUrl ??
    (exam.sebExamToken ? `${backendOrigin}/seb/gate/${exam.sebExamToken}` : undefined);

  const primaryAction = (
    <>
      {exam.status === 'draft' && (
        <button
          type="button"
          className="button button--primary button--sm"
          onClick={handlePublish}
          disabled={isPublishing}
        >
          {isPublishing ? 'Publishing...' : 'Publish Exam'}
        </button>
      )}
      {exam.status === 'active' && (
        <button type="button" className="button button--danger button--sm" onClick={handleClose}>
          Close Exam
        </button>
      )}
      {exam.status === 'closed' && (
        <button
          type="button"
          className="button button--primary button--sm"
          onClick={handleRepublish}
          disabled={isRepublishing || !canRepublish}
        >
          {isRepublishing ? 'Republishing...' : 'Republish'}
        </button>
      )}
    </>
  );

  return (
    <div className="settings-page">
      <ExamWorkspaceNav
        examId={exam.id}
        title={exam.title}
        courseCode={exam.erpCourseCode || 'General'}
        status={exam.status}
        assessmentType={exam.assessmentType}
        submittedCount={stats?.totalSubmitted}
        actions={primaryAction}
      />

      {exam.status === 'draft' && <ExamStepper currentStep={3} examId={id} />}

      {exam.description && <p className="panel-subtitle" style={{ marginTop: '-0.5rem' }}>{exam.description}</p>}

      {error && <div className="dash-alert dash-alert-error">{error}</div>}

      {/* Step 3: Review & Publish Hero Card (when in draft) */}
      {exam.status === 'draft' && (
        <div className="card draft-review-card">
          <div className="draft-review-main">
            <div className="draft-review-info">
              <span className="status-pill status-pill--highlight">Step 3: Review &amp; Launch</span>
              <h2 className="draft-review-title">Ready for Final Launch</h2>
              <p className="draft-review-subtitle">
                Review questions and environment policies below, then publish to open the assessment for students.
              </p>
            </div>
            <div className="draft-review-actions">
              <button
                type="button"
                className="button button--secondary button--sm"
                onClick={() => navigate(`/dashboard/exams/${id}/builder`)}
              >
                ← Edit Questions &amp; Paper
              </button>
              <button
                type="button"
                className="button button--secondary button--sm"
                onClick={handleDownloadSeb}
                title="Download and test the SEB configuration file on this computer"
              >
                <IconDownload size={14} />
                <span>Test .seb File</span>
              </button>
              <button
                type="button"
                className="button button--primary"
                onClick={handlePublish}
                disabled={isPublishing}
              >
                {isPublishing ? 'Publishing...' : 'Publish Assessment Now →'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Student Access & Exam Hall Deployment Section */}
      <div className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">Student Access &amp; Lab Deployment</h3>
            <p className="panel-subtitle">
              Choose how students take the exam vs. how university computer labs are configured.
            </p>
          </div>
        </div>
        <div className="card-body" style={{ paddingTop: 0 }}>
          <div className="access-distribution-grid">
            {/* Tile 1: Student Self-Service (Portal & PIN) */}
            <div className="access-card">
              <div>
                <div className="access-card-head">
                  <span className="access-card-badge access-card-badge--primary">Student Self-Service</span>
                  {exam.status === 'active' && (
                    <span className="status-pill status-pill--success" style={{ fontSize: '0.72rem' }}>
                      Live on Portal
                    </span>
                  )}
                  {exam.status === 'draft' && (
                    <span className="status-pill status-pill--muted" style={{ fontSize: '0.72rem' }}>
                      Pending Publish
                    </span>
                  )}
                </div>
                <h4 className="access-card-title">Multitech Student Portal</h4>
                <p className="access-card-desc">
                  Students log in with their Student ID to launch Safe Exam Browser directly or obtain their one-time 6-digit session PIN.
                </p>
              </div>
              <div className="access-card-footer">
                <span className="status-pill status-pill--muted" style={{ fontFamily: 'var(--mono)', fontSize: '0.76rem' }}>
                  exams.multitech.ac.ug
                </span>
                {exam.status === 'active' && (
                  <button
                    type="button"
                    className="button button--secondary button--sm"
                    onClick={handleSyncErp}
                    disabled={isSyncingErp}
                  >
                    <IconRefresh size={13} />
                    <span>{isSyncingErp ? 'Syncing...' : 'Re-sync Portal'}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Tile 2: Exam Hall / Lab Desktop File */}
            <div className="access-card">
              <div>
                <div className="access-card-head">
                  <span className="access-card-badge access-card-badge--lab">Computer Lab / Exam Hall</span>
                  <span className="status-pill status-pill--muted" style={{ fontSize: '0.72rem' }}>
                    Desktop .seb
                  </span>
                </div>
                <h4 className="access-card-title">Lab Desktop .seb File</h4>
                <p className="access-card-desc">
                  Pre-configured package for university computer labs. Launching this file starts Safe Exam Browser locked to this assessment.
                </p>
              </div>
              <div className="access-card-footer">
                <button
                  type="button"
                  className="button button--secondary button--sm"
                  onClick={handleDownloadSeb}
                >
                  <IconDownload size={14} />
                  <span>Download Lab .seb</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Exam Details Card — always visible, editable for non-closed exams */}
      <div className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">Exam Details</h3>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            {/* Submissions stat inline in header */}
            <span style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)' }}>
              <strong style={{ color: 'var(--color-text)' }}>{stats?.totalSubmitted ?? 0}</strong> submitted
              &nbsp;·&nbsp;
              <strong style={{ color: 'var(--color-text)' }}>{stats?.totalJoined ?? 0}</strong> joined
            </span>
            {!editingDetails && exam.status !== 'closed' && (
              <button
                type="button"
                className="button button--secondary button--sm"
                onClick={() => setEditingDetails(true)}
              >
                <IconEdit size={14} />
                <span>Edit</span>
              </button>
            )}
          </div>
        </div>

        <div className="card-body">
          {editingDetails ? (
            <div>
              <div className="form-grid form-grid--2">
                <div className="form-group" style={{ gridColumn: '1 / -1' }}>
                  <label className="form-label">Title</label>
                  <input
                    className="form-input"
                    type="text"
                    value={detailsForm.title}
                    onChange={(e) => setDetailsForm((p) => ({ ...p, title: e.target.value }))}
                    placeholder="Exam title"
                  />
                </div>
                <div className="form-group" style={{ gridColumn: '1 / -1' }}>
                  <label className="form-label">Description <span className="form-label-hint">(optional)</span></label>
                  <textarea
                    className="form-input"
                    rows={2}
                    value={detailsForm.description}
                    onChange={(e) => setDetailsForm((p) => ({ ...p, description: e.target.value }))}
                    placeholder="Brief description shown to students"
                    style={{ resize: 'vertical' }}
                  />
                </div>
                <div className="form-group">
                  <label className="form-label">Start Date & Time</label>
                  <input
                    className="form-input"
                    type="datetime-local"
                    value={detailsForm.startTime}
                    onChange={(e) => setDetailsForm((p) => ({ ...p, startTime: e.target.value }))}
                  />
                </div>
                <div className="form-group">
                  <label className="form-label">Duration (minutes)</label>
                  <input
                    className="form-input"
                    type="number"
                    min={5}
                    max={480}
                    value={detailsForm.durationMinutes}
                    onChange={(e) => setDetailsForm((p) => ({ ...p, durationMinutes: Number(e.target.value) }))}
                  />
                </div>
                <div className="form-group">
                  <label className="form-label">Late Join Buffer (minutes)</label>
                  <input
                    className="form-input"
                    type="number"
                    min={0}
                    max={30}
                    value={detailsForm.windowBufferMinutes}
                    onChange={(e) => setDetailsForm((p) => ({ ...p, windowBufferMinutes: Number(e.target.value) }))}
                  />
                </div>
                <div className="form-group">
                  <label className="form-label">Assessment Type</label>
                  <select
                    className="form-input"
                    value={detailsForm.assessmentType}
                    onChange={(e) => setDetailsForm((p) => ({ ...p, assessmentType: e.target.value as 'final_exam' | 'coursework' }))}
                  >
                    <option value="final_exam">Final Exam</option>
                    <option value="coursework">Coursework</option>
                  </select>
                </div>
                <div className="form-group">
                  <label className="form-label">Grading Weight (%)</label>
                  <input
                    className="form-input"
                    type="number"
                    min={1}
                    max={100}
                    value={detailsForm.weightPercentage}
                    onChange={(e) => setDetailsForm((p) => ({ ...p, weightPercentage: Number(e.target.value) }))}
                  />
                </div>
                {exam.erpCourseCode && (
                  <div className="form-group">
                    <label className="form-label">Course Code</label>
                    <input
                      className="form-input"
                      type="text"
                      value={exam.erpCourseCode}
                      disabled
                      style={{ opacity: 0.6 }}
                    />
                  </div>
                )}
              </div>
              {detailsSaveError && (
                <div className="dash-alert dash-alert-error" style={{ marginTop: '0.75rem' }}>
                  {detailsSaveError}
                </div>
              )}
              <div className="form-actions" style={{ marginTop: '1.25rem' }}>
                <button
                  type="button"
                  className="button button--secondary"
                  onClick={() => { setEditingDetails(false); setDetailsSaveError(''); }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="button button--primary"
                  onClick={handleSaveDetails}
                  disabled={isSavingDetails || !detailsForm.title.trim()}
                >
                  {isSavingDetails ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </div>
          ) : (
            <div className="detail-settings-list">
              <div className="detail-setting-row">
                <span className="detail-setting-key">Starts</span>
                <span className="detail-setting-val">
                  {formatDateTimeCompact(exam.startTime)}
                </span>
              </div>
              <div className="detail-setting-row">
                <span className="detail-setting-key">Ends</span>
                <span className="detail-setting-val">{formatDateTimeCompact(exam.endTime)}</span>
              </div>
              <div className="detail-setting-row">
                <span className="detail-setting-key">Duration</span>
                <span className="detail-setting-val">
                  {formatDuration(exam.durationMinutes)}
                  {(exam.windowBufferMinutes ?? 0) > 0 && (
                    <span className="text-muted" style={{ fontSize: '0.82rem', marginLeft: '0.4rem' }}>
                      +{exam.windowBufferMinutes}min access buffer
                    </span>
                  )}
                </span>
              </div>
              <div className="detail-setting-row">
                <span className="detail-setting-key">Assessment</span>
                <span className="detail-setting-val">
                  {exam.assessmentType === 'coursework' ? 'Coursework' : 'Final Exam'}
                  &ensp;·&ensp;
                  <strong>{exam.weightPercentage ?? (exam.assessmentType === 'coursework' ? 40 : 60)}%</strong> of grade
                </span>
              </div>
              <div className="detail-setting-row">
                <span className="detail-setting-key">Format</span>
                <span className="detail-setting-val">
                  {exam.questionSource === 'pdf' ? 'PDF Question Paper' : 'Question Builder'}
                  &ensp;·&ensp;
                  {exam.allowFileUpload ? 'File uploads enabled' : 'No file attachments'}
                </span>
              </div>
              {exam.erpCourseCode && (
                <div className="detail-setting-row">
                  <span className="detail-setting-key">Course</span>
                  <span className="detail-setting-val">{exam.erpCourseCode}</span>
                </div>
              )}
              {exam.description && (
                <div className="detail-setting-row">
                  <span className="detail-setting-key">Description</span>
                  <span className="detail-setting-val" style={{ color: 'var(--color-text-muted)' }}>{exam.description}</span>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Safe Exam Browser Configuration Card */}
      <div className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">Security &amp; Environment Settings</h3>
            <p className="panel-subtitle">
              Permitted local applications, file upload policy, and screen restrictions.
            </p>
          </div>
          {!editingSebSettings && exam.status !== 'closed' && (
            <button
              type="button"
              className="button button--secondary button--sm"
              onClick={() => setEditingSebSettings(true)}
            >
              Configure Settings
            </button>
          )}
        </div>

        <div className="card-body">
          {editingSebSettings ? (
            <div>
              <SebSettingsConfig
                sebSettings={sebSettingsInput}
                allowFileUpload={fileUploadInput}
                onChangeSettings={setSebSettingsInput}
                onChangeFileUpload={setFileUploadInput}
              />
              <div className="form-actions" style={{ marginTop: '1.25rem' }}>
                <button
                  type="button"
                  className="button button--secondary"
                  onClick={() => setEditingSebSettings(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="button button--primary"
                  onClick={handleSaveSebSettings}
                  disabled={isSavingSebSettings}
                >
                  {isSavingSebSettings ? 'Saving...' : 'Save Settings'}
                </button>
              </div>
            </div>
          ) : (
            <div className="detail-settings-list">
              <div className="detail-setting-row">
                <span className="detail-setting-key">Whitelisted Apps</span>
                <div className="detail-setting-val">
                  {(exam.sebSettings?.permittedProcesses?.length ?? 0) > 0 ? (
                    <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                      {exam.sebSettings?.permittedProcesses?.map((p) => (
                        <span key={p.executable} className="dash-course-pill">
                          {p.title || p.executable}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-muted">None (Browser Only)</span>
                  )}
                </div>
              </div>

              <div className="detail-setting-row">
                <span className="detail-setting-key">Display Policy</span>
                <span className="detail-setting-val detail-setting-icon-val">
                  {exam.sebSettings?.allowedDisplays === 1 && exam.sebSettings?.internalDisplayOnly ? (
                    <>
                      <IconLock size={14} />
                      <span>Single Internal Screen (Strict)</span>
                    </>
                  ) : (
                    <>
                      <IconMonitor size={14} />
                      <span>External / Dual Monitors Permitted</span>
                    </>
                  )}
                </span>
              </div>

              <div className="detail-setting-row">
                <span className="detail-setting-key">Student File Uploads</span>
                <span
                  className="detail-setting-val detail-setting-icon-val"
                  style={{
                    color: exam.allowFileUpload ? 'var(--color-success)' : 'var(--color-text-muted)',
                    fontWeight: 600,
                  }}
                >
                  {exam.allowFileUpload ? (
                    <>
                      <IconCheck size={14} />
                      <span>Enabled</span>
                    </>
                  ) : (
                    <span>Disabled</span>
                  )}
                </span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Advanced SEB Gateway URL Section */}
      <div>
        <button
          type="button"
          onClick={() => setShowAdvancedSeb(!showAdvancedSeb)}
          className="button button--ghost button--sm"
        >
          {showAdvancedSeb ? <IconChevronUp size={14} /> : <IconChevronDown size={14} />}
          <span>{showAdvancedSeb ? 'Hide Gateway Details' : 'SEB Gateway Details'}</span>
        </button>
      </div>

      {showAdvancedSeb && sebGateUrl && (
        <div className="card">
          <div className="card-header">
            <div>
              <h4 className="card-title">SEB Gateway Connection URL</h4>
              <p className="panel-subtitle">Embedded inside student .seb launch configurations.</p>
            </div>
          </div>
          <div className="card-body">
            <code className="code-box">{sebGateUrl}</code>
            <div style={{ marginTop: '0.75rem', display: 'flex', gap: '0.5rem' }}>
              <button
                type="button"
                className="button button--secondary button--sm"
                onClick={() => {
                  navigator.clipboard.writeText(sebGateUrl);
                  alert('URL copied to clipboard');
                }}
              >
                Copy URL
              </button>
              <button
                type="button"
                className="button button--secondary button--sm"
                onClick={handleRegenerateToken}
                disabled={isRegenerating}
              >
                {isRegenerating ? 'Regenerating...' : 'Regenerate Token'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
