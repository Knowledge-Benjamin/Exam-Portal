// Shared TypeScript interfaces used across the client

export type UserRole = 'admin' | 'teacher' | 'student';
export type ExamStatus = 'draft' | 'active' | 'closed';
export type QuestionType = 'short_answer' | 'long_answer' | 'multiple_choice';
export type QuestionSource = 'pdf' | 'builder';

export interface User {
  id: string;
  fullName: string;
  email: string;
  role: UserRole;
  googleServiceAccountEmail?: string | null;
  googlePrivateKey?: string | null;
  googleDriveFolderId?: string | null;
  googleDriveOAuthConnected?: boolean;
  createdAt?: string;
}

export interface PermittedProcess {
  executable: string;
  originalName?: string;
  path?: string;
  title?: string;
  allowUserToChooseApp?: boolean;
  os?: 0 | 1;
  autostart?: boolean;
}

export interface SebSettings {
  permittedProcesses?: PermittedProcess[];
  allowedDisplays?: number;
  internalDisplayOnly?: boolean;
  allowSpellCheck?: boolean;
  allowDictionaryLookup?: boolean;
  browserWindowAllowReload?: boolean;
  showTaskBar?: boolean;
  taskBarHeight?: number;
  showTime?: boolean;
  showInputLanguage?: boolean;
  allowQuit?: boolean;
  quitURLConfirm?: boolean;
  hashedQuitPassword?: string;
  URLFilterEnable?: boolean;
}

export interface Exam {
  id: string;
  title: string;
  erpCourseCode?: string;
  description?: string;
  teacherId: string;
  pdfPath?: string;
  questionSource: QuestionSource;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  windowBufferMinutes: number;
  allowFileUpload: boolean;
  assessmentType?: 'final_exam' | 'coursework';
  weightPercentage?: number;
  sebConfigKey?: string | null;
  sebExamToken?: string;
  sebSettings?: SebSettings;
  status: ExamStatus;
  archivedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExamWithGateUrl extends Exam {
  sebGateUrl?: string;
}

export interface Question {
  id: string;
  examId: string;
  orderIndex: number;
  type: QuestionType;
  prompt: string;
  options?: string[];
  marks: number;
}

export interface Submission {
  id: string;
  examId: string;
  studentName: string;
  studentRegNumber: string;
  answers: Record<string, string> & { freeformPlain?: string };
  isFinal: boolean;
  forcedSubmit?: boolean;
  submittedAt?: string;
  marksAwarded?: number;
  teacherNote?: string;
  submissionFileId?: string;
  submissionFileName?: string;
  submissionFileType?: string;
  submissionFileSize?: number;
  submissionFiles?: SubmissionFile[];
  forensicsTimeline?: any[];
  createdAt: string;
  updatedAt: string;
}

export interface SubmissionFile {
  id: string;
  fileName: string;
  fileType: string;
  fileSize: number;
  createdAt: string;
}

export interface ApiError {
  error: string;
  details?: Array<{ field: string; message: string }>;
}

// Exam creation form state
export interface CreateExamForm {
  title: string;
  description: string;
  erpCourseCode: string;
  questionSource: QuestionSource;
  startTime: string;
  durationMinutes: number;
  windowBufferMinutes: number;
  allowFileUpload: boolean;
  assessmentType?: 'final_exam' | 'coursework';
  weightPercentage?: number;
  sebSettings?: SebSettings;
}

// Question builder form state
export interface QuestionForm {
  type: QuestionType;
  prompt: string;
  options: string[];
  marks: number;
}
