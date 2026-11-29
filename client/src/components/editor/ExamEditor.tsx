import { useCallback, useEffect, useRef, useState } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import TextAlign from '@tiptap/extension-text-align';
import Placeholder from '@tiptap/extension-placeholder';
import Typography from '@tiptap/extension-typography';
import type { Exam, Submission } from '../../types';
import { EditorToolbar } from './EditorToolbar';

interface ExamEditorProps {
  content: string;
  onChange: (html: string) => void;
  exam: Exam;
  submission: Submission | null;
  readOnly?: boolean;
}

const A4_PAGE_HEIGHT = 1123;

export function ExamEditor({ content, onChange, exam, submission, readOnly = false }: ExamEditorProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const paperRef = useRef<HTMLDivElement>(null);
  const [pageInfo, setPageInfo] = useState({ currentPage: 1, totalPages: 1 });
  const examDate = new Date(exam.startTime);
  const scheduledDate = Number.isNaN(examDate.getTime())
    ? '—'
    : examDate.toLocaleDateString(undefined, { day: '2-digit', month: 'long', year: 'numeric' });
  const assessmentLabel = exam.assessmentType === 'coursework'
    ? 'Coursework'
    : exam.assessmentType === 'final_exam'
      ? 'Final examination'
      : 'Examination';

  const editor = useEditor({
    extensions: [
      StarterKit,
      Underline,
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Typography,
      Placeholder.configure({
        placeholder: 'Begin your answer here. Your work is autosaved continuously.',
      }),
    ],
    content,
    editable: !readOnly,
    onUpdate: ({ editor }) => {
      onChange(editor.getHTML());
    },
    editorProps: {
      attributes: {
        class: 'exam-prose exam-answer-sheet-editor focus:outline-none',
        'aria-label': 'Examination answer sheet',
        spellcheck: 'true',
      },
    },
  });

  const updatePageInfo = useCallback(() => {
    const scrollElement = scrollRef.current;
    const paperElement = paperRef.current;
    if (!scrollElement || !paperElement) return;

    const totalPages = Math.max(1, Math.ceil(paperElement.scrollHeight / A4_PAGE_HEIGHT));
    const paperTopOffset = 24;
    const currentPage = Math.min(
      totalPages,
      Math.floor(Math.max(0, scrollElement.scrollTop - paperTopOffset) / A4_PAGE_HEIGHT) + 1,
    );
    setPageInfo((current) => (
      current.currentPage === currentPage && current.totalPages === totalPages
        ? current
        : { currentPage, totalPages }
    ));
  }, []);

  useEffect(() => {
    if (!editor) return;

    const scrollElement = scrollRef.current;
    const paperElement = paperRef.current;
    if (!scrollElement || !paperElement) return;

    updatePageInfo();
    scrollElement.addEventListener('scroll', updatePageInfo, { passive: true });
    const resizeObserver = new ResizeObserver(updatePageInfo);
    resizeObserver.observe(paperElement);

    return () => {
      scrollElement.removeEventListener('scroll', updatePageInfo);
      resizeObserver.disconnect();
    };
  }, [editor, updatePageInfo]);

  // Sync external content changes only when not focused
  useEffect(() => {
    if (editor && content && !editor.isFocused && editor.getHTML() !== content) {
      editor.commands.setContent(content);
    }
  }, [content, editor]);

  return (
    <section className="exam-answer-sheet" aria-label="Examination answer sheet">
      {!readOnly && <EditorToolbar editor={editor} />}

      <div className="exam-answer-sheet-scroll" ref={scrollRef}>
        <article className="exam-answer-sheet-paper" ref={paperRef}>
          <header className="exam-answer-sheet-header">
            <div className="exam-answer-sheet-masthead">
              <div className="exam-answer-sheet-institution">
                <img src="/logo_asset.png" alt="Multitech Business School" className="exam-answer-sheet-logo" />
                <div>
                  <p className="exam-answer-sheet-document-type">Examination answer script</p>
                </div>
              </div>
              <div className="exam-answer-sheet-classification">
                <span>Candidate copy</span>
                <span>Secure assessment</span>
              </div>
            </div>

            <div className="exam-answer-sheet-title-block">
              <p className="exam-answer-sheet-eyebrow">{assessmentLabel}</p>
              <h1>{exam.title}</h1>
              <div className="exam-answer-sheet-exam-meta">
                <span><strong>Course</strong> {exam.erpCourseCode || '—'}</span>
                <span><strong>Date</strong> {scheduledDate}</span>
                <span><strong>Duration</strong> {exam.durationMinutes} minutes</span>
              </div>
            </div>

            <div className="exam-answer-sheet-candidate">
              <div>
                <span>Candidate name</span>
                <strong>{submission?.studentName || 'Candidate'}</strong>
              </div>
              <div>
                <span>Registration number</span>
                <strong>{submission?.studentRegNumber || '—'}</strong>
              </div>
            </div>
          </header>

          <section className="exam-answer-sheet-response" aria-label="Candidate response">
            <div className="exam-answer-sheet-response-heading">
              <span>Candidate response</span>
              <span>Write clearly and answer in the required order</span>
            </div>
            <EditorContent editor={editor} />
          </section>

          <footer className="exam-answer-sheet-footer">
            <span>Multitech Business School <span aria-hidden="true">·</span> Examination answer script</span>
            <span>{pageInfo.totalPages} {pageInfo.totalPages === 1 ? 'page' : 'pages'}</span>
          </footer>
        </article>
      </div>

      <div className="exam-answer-sheet-page-status" aria-live="polite">
        <span>A4 answer sheet <span aria-hidden="true">·</span> Inter</span>
        <span>Page {pageInfo.currentPage} of {pageInfo.totalPages}</span>
      </div>

      <style>{`
        .exam-answer-sheet {
          height: 100%;
          min-height: 0;
          display: flex;
          flex-direction: column;
          overflow: hidden;
          border: 1px solid #dce3ed;
          border-radius: 12px;
          background: #f1f4f8;
          box-shadow: 0 8px 24px rgba(20, 42, 75, 0.06);
          color: #17243b;
          font-family: Inter, ui-sans-serif, system-ui, -apple-system, sans-serif;
        }
        .exam-answer-sheet-scroll {
          flex: 1;
          min-height: 0;
          overflow: auto;
          padding: 24px 18px 32px;
          background: #edf1f6;
        }
        .exam-answer-sheet-paper {
          position: relative;
          display: flex;
          flex-direction: column;
          width: min(100%, 794px);
          min-height: 1123px;
          margin: 0 auto;
          padding: 42px 58px 34px;
          border: 1px solid #e1e6ed;
          background: #fff;
          box-shadow: 0 8px 28px rgba(23, 36, 59, 0.10), 0 1px 3px rgba(23, 36, 59, 0.05);
        }
        .exam-answer-sheet-masthead,
        .exam-answer-sheet-institution,
        .exam-answer-sheet-classification,
        .exam-answer-sheet-exam-meta,
        .exam-answer-sheet-footer,
        .exam-answer-sheet-page-status {
          display: flex;
          align-items: center;
          justify-content: space-between;
        }
        .exam-answer-sheet-masthead {
          gap: 20px;
          padding-bottom: 20px;
          border-bottom: 2px solid #174b8f;
        }
        .exam-answer-sheet-institution { justify-content: flex-start; gap: 12px; min-width: 0; }
        .exam-answer-sheet-logo { display: block; width: 220px; max-width: 100%; height: auto; object-fit: contain; flex: 0 1 auto; }
        .exam-answer-sheet-document-type {
          margin: 0;
          color: #53647b;
          font-size: 9px;
          font-weight: 700;
          letter-spacing: 0.09em;
          line-height: 1.45;
          text-transform: uppercase;
        }
        .exam-answer-sheet-classification {
          flex: 0 0 auto;
          flex-direction: column;
          align-items: flex-end;
          gap: 4px;
          color: #53647b;
          font-size: 9px;
          font-weight: 700;
          letter-spacing: 0.1em;
          line-height: 1.35;
          text-align: right;
          text-transform: uppercase;
        }
        .exam-answer-sheet-classification span:first-child {
          padding: 5px 8px;
          border: 1px solid #c9d8e9;
          border-radius: 3px;
          color: #174b8f;
        }
        .exam-answer-sheet-title-block { padding: 25px 0 20px; }
        .exam-answer-sheet-eyebrow {
          margin: 0 0 6px;
          color: #2363a5;
          font-size: 10px;
          font-weight: 800;
          letter-spacing: 0.14em;
          text-transform: uppercase;
        }
        .exam-answer-sheet-title-block h1 {
          margin: 0;
          color: #142a47;
          font-family: Inter, ui-sans-serif, system-ui, -apple-system, sans-serif;
          font-size: 23px;
          font-weight: 700;
          letter-spacing: -0.035em;
          line-height: 1.3;
          overflow-wrap: anywhere;
        }
        .exam-answer-sheet-exam-meta {
          justify-content: flex-start;
          flex-wrap: wrap;
          gap: 8px 22px;
          margin-top: 12px;
          color: #53647b;
          font-size: 11px;
          line-height: 1.5;
        }
        .exam-answer-sheet-exam-meta strong {
          margin-right: 4px;
          color: #263b58;
          font-weight: 700;
        }
        .exam-answer-sheet-candidate {
          display: grid;
          grid-template-columns: 1.3fr 1fr;
          gap: 22px;
          padding: 14px 16px;
          border: 1px solid #dbe3ec;
          border-left: 3px solid #2363a5;
          background: #f8fafc;
        }
        .exam-answer-sheet-candidate div { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
        .exam-answer-sheet-candidate span {
          color: #68788d;
          font-size: 9px;
          font-weight: 700;
          letter-spacing: 0.11em;
          text-transform: uppercase;
        }
        .exam-answer-sheet-candidate strong {
          color: #172d4a;
          font-size: 12px;
          font-weight: 700;
          overflow-wrap: anywhere;
        }
        .exam-answer-sheet-response { flex: 1; display: flex; flex-direction: column; }
        .exam-answer-sheet-response-heading {
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          gap: 12px;
          margin-top: 23px;
          padding-bottom: 8px;
          border-bottom: 1px solid #dce3eb;
        }
        .exam-answer-sheet-response-heading span:first-child {
          color: #263b58;
          font-size: 10px;
          font-weight: 800;
          letter-spacing: 0.12em;
          text-transform: uppercase;
        }
        .exam-answer-sheet-response-heading span:last-child {
          color: #7a8798;
          font-size: 9px;
          text-align: right;
        }
        .exam-answer-sheet-editor {
          min-height: 650px;
          padding: 22px 0 34px;
          color: #27364b;
          font-family: Inter, ui-sans-serif, system-ui, -apple-system, sans-serif;
          font-size: 14px;
          line-height: 1.85;
          text-align: justify;
          text-justify: inter-word;
          overflow-wrap: anywhere;
        }
        .exam-answer-sheet-editor:focus { outline: none; }
        .exam-answer-sheet-editor h1,
        .exam-answer-sheet-editor h2,
        .exam-answer-sheet-editor h3 {
          color: #173b69;
          font-family: Inter, ui-sans-serif, system-ui, -apple-system, sans-serif;
          font-weight: 700;
          line-height: 1.4;
          text-align: left;
        }
        .exam-answer-sheet-editor h1 { margin: 1.2em 0 0.45em; font-size: 1.5em; }
        .exam-answer-sheet-editor h2 { margin: 1em 0 0.4em; font-size: 1.25em; }
        .exam-answer-sheet-editor h3 { margin: 0.8em 0 0.35em; font-size: 1.1em; }
        .exam-answer-sheet-editor p { margin: 0 0 0.8em; }
        .exam-answer-sheet-editor p.is-editor-empty:first-child::before {
          float: left;
          height: 0;
          color: #8a97a8;
          content: attr(data-placeholder);
          font-style: italic;
          pointer-events: none;
          text-align: left;
        }
        .exam-answer-sheet-editor ul { margin: 0 0 0.8em; padding-left: 1.5rem; list-style: disc; }
        .exam-answer-sheet-editor ol { margin: 0 0 0.8em; padding-left: 1.5rem; list-style: decimal; }
        .exam-answer-sheet-editor li { margin-bottom: 0.2em; }
        .exam-answer-sheet-editor strong { color: #172d4a; font-weight: 700; }
        .exam-answer-sheet-editor em { font-style: italic; }
        .exam-answer-sheet-editor u { text-decoration: underline; }
        .exam-answer-sheet-editor s { text-decoration: line-through; }
        .exam-answer-sheet-editor blockquote {
          margin: 1em 0;
          padding-left: 1rem;
          border-left: 3px solid #2363a5;
          color: #52647a;
          font-style: italic;
          text-align: left;
        }
        .exam-answer-sheet-editor hr { margin: 1.5em 0; border: 0; border-top: 1px solid #dce3eb; }
        .exam-answer-sheet-editor code {
          padding: 0.15em 0.35em;
          border-radius: 3px;
          background: #eff3f8;
          color: #174b8f;
          font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
          font-size: 0.9em;
        }
        .exam-answer-sheet-editor pre {
          margin: 0 0 1em;
          padding: 1rem;
          border-radius: 4px;
          background: #1e293b;
          color: #f8fafc;
          overflow-x: auto;
          text-align: left;
        }
        .exam-answer-sheet-editor pre code { padding: 0; background: none; color: inherit; }
        .exam-answer-sheet-footer {
          gap: 12px;
          margin-top: auto;
          padding-top: 12px;
          border-top: 1px solid #dce3eb;
          color: #718096;
          font-size: 9px;
          font-weight: 600;
          letter-spacing: 0.045em;
          text-transform: uppercase;
        }
        .exam-answer-sheet-page-status {
          flex: 0 0 auto;
          min-height: 38px;
          padding: 0 16px;
          border-top: 1px solid #dce3eb;
          background: #fff;
          color: #64748b;
          font-size: 10px;
          font-weight: 600;
          letter-spacing: 0.035em;
        }
        .exam-answer-sheet-page-status span:last-child { color: #174b8f; font-variant-numeric: tabular-nums; }
        @media (max-width: 600px) {
          .exam-answer-sheet-scroll { padding: 12px 8px 20px; }
          .exam-answer-sheet-paper { padding: 28px 24px; }
          .exam-answer-sheet-masthead { align-items: flex-start; }
          .exam-answer-sheet-logo { width: 175px; }
          .exam-answer-sheet-document-type { font-size: 9px; }
          .exam-answer-sheet-classification { font-size: 8px; }
          .exam-answer-sheet-title-block h1 { font-size: 19px; }
          .exam-answer-sheet-candidate { grid-template-columns: 1fr; gap: 12px; }
          .exam-answer-sheet-response-heading { align-items: flex-start; flex-direction: column; }
          .exam-answer-sheet-response-heading span:last-child { text-align: left; }
        }
      `}</style>
    </section>
  );
}
