/**
 * Forensic Telemetry & Robust Rejoin Recoverability Engine
 * Tracks student activity timeline, keystroke milestones, paste spikes, and app switches.
 */

export interface ForensicEvent {
  id: string;
  type:
    | 'join'
    | 'reconnect'
    | 'left'
    | 'keystroke_milestone'
    | 'abnormal_paste'
    | 'app_switch'
    | 'window_blur'
    | 'file_attach'
    | 'file_upload_started'
    | 'clipboard_copy'
    | 'clipboard_cut'
    | 'clipboard_paste'
    | 'policy_violation'
    | 'proctor_whisper_received'
    | 'proctor_broadcast_received'
    | 'permitted_app_opened'
    | 'permitted_app_closed'
    | 'permitted_app_observed'
    | 'file_change_observed'
    | 'agent_status'
    | 'submission_completed';
  timestamp: string;
  title: string;
  description: string;
  severity: 'normal' | 'info' | 'warning' | 'critical';
  metadata?: {
    questionId?: string;
    questionLabel?: string;
    answerId?: string;
    answerStart?: number;
    wordCount?: number;
    charCount?: number;
    clipboardText?: string;
    clipboardCaptureSource?: 'paste_event' | 'recent_in_exam_copy';
    sourceLabel?: string;
    locationLabel?: string;
    matchedCopyEventId?: string;
    inputType?: string;
    wasBlocked?: boolean;
    isTrusted?: boolean;
    pasteWordCount?: number;
    durationSeconds?: number;
    appName?: string;
    fileName?: string;
    fileSize?: number;
    speedWpm?: number;
    processId?: number;
    directory?: string;
    changeAction?: string;
    attribution?: string;
    permittedAppsRunning?: string[];
    permittedExecutables?: string[];
    monitoredDirectories?: string[];
    elevation?: string;
    agentObservedAt?: string;
    source?: string;
  };
}

export interface ClipboardActivityDetails {
  text: string;
  locationLabel: string;
  answerId?: string;
  answerStart?: number;
  inputType: string;
  wasBlocked: boolean;
  isTrusted: boolean;
}

function normalizeClipboardText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function countWords(text: string): number {
  if (!text) return 0;
  // Strip HTML tags if freeform rich text
  const clean = text.replace(/<[^>]*>/g, ' ').trim();
  if (!clean) return 0;
  return clean.split(/\s+/).filter(Boolean).length;
}

/**
 * Intelligent field-by-field merge between server answers and local cache.
 * Resolves network drop disconnects by always picking whichever has more content
 * so no typed words are ever lost on reconnect or refresh.
 */
export function mergeRecoveredAnswers(
  serverAnswers: Record<string, string> = {},
  localAnswers: Record<string, string> = {},
): Record<string, string> {
  const merged: Record<string, string> = { ...serverAnswers };

  for (const [key, localVal] of Object.entries(localAnswers)) {
    const serverVal = serverAnswers[key] || '';
    if (!serverVal) {
      merged[key] = localVal;
    } else if (localVal && localVal.length > serverVal.length) {
      // Local version has more characters/words written while offline
      merged[key] = localVal;
    }
  }

  return merged;
}

export class ForensicsTracker {
  public readonly examId: string;
  public readonly submissionId: string;
  private storageKey: string;
  private events: ForensicEvent[] = [];
  private lastQuestionWordCounts: Map<string, number> = new Map();
  private lastInputTimes: Map<string, number> = new Map();
  private lastMilestoneWordCounts: Map<string, number> = new Map();
  private mostRecentClipboardCopy: ForensicEvent | null = null;

  constructor(examId: string, submissionId: string) {
    this.examId = examId;
    this.submissionId = submissionId;
    this.storageKey = `exam_forensics_${examId}_${submissionId}`;
    this.loadPersistedEvents();
  }

  private loadPersistedEvents() {
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (raw) {
        this.events = JSON.parse(raw);
      }
    } catch {}
  }

  private persist() {
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.events));
    } catch {}
  }

  public getEvents(): ForensicEvent[] {
    return [...this.events];
  }

  public acknowledgeEvents(eventIds: string[]): void {
    if (eventIds.length === 0) return;
    const acknowledged = new Set(eventIds);
    this.events = this.events.filter((event) => !acknowledged.has(event.id));
    this.persist();
  }

  public clearPersistedEvents(): void {
    this.events = [];
    try {
      localStorage.removeItem(this.storageKey);
    } catch (error) {
      console.warn('[forensics] Could not clear local event cache:', error);
    }
  }

  public recordEvent(
    type: ForensicEvent['type'],
    title: string,
    description: string,
    severity: ForensicEvent['severity'] = 'normal',
    metadata?: ForensicEvent['metadata'],
  ): ForensicEvent {
    const event: ForensicEvent = {
      id: `fe_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      type,
      timestamp: new Date().toISOString(),
      title,
      description,
      severity,
      metadata,
    };

    this.events.push(event);
    this.persist();
    return event;
  }

  /**
   * Evaluates text changes for natural writing milestones vs. sudden abnormal paste spikes.
   */
  public analyzeTextChange(
    questionId: string,
    newText: string,
    questionLabel: string = 'Question',
    inputType?: string,
  ): ForensicEvent | null {
    const now = Date.now();
    const prevWords = this.lastQuestionWordCounts.get(questionId) || 0;
    const currentWords = countWords(newText);
    const wordDiff = currentWords - prevWords;

    const lastTime = this.lastInputTimes.get(questionId) || now;
    const timeDeltaMs = Math.max(100, now - lastTime);
    this.lastInputTimes.set(questionId, now);
    this.lastQuestionWordCounts.set(questionId, currentWords);

    // Abnormal Spike Detection:
    // If word count jumps by >= 35 words in under 1.5 seconds, this is a paste or external injection.
    if (wordDiff >= 35 && timeDeltaMs < 1800) {
      return this.recordEvent(
        'abnormal_paste',
        `Abnormal Spike in ${questionLabel}`,
        `Inserted ${wordDiff} words in ${(timeDeltaMs / 1000).toFixed(1)}s (potential external clipboard paste)`,
        'critical',
        {
          questionId,
          questionLabel,
          wordCount: currentWords,
          pasteWordCount: wordDiff,
          durationSeconds: Math.round(timeDeltaMs / 1000),
          inputType,
        },
      );
    }

    // Natural milestone logging (every 50-100 words written):
    const lastMilestone = this.lastMilestoneWordCounts.get(questionId) || 0;
    if (currentWords - lastMilestone >= 60) {
      this.lastMilestoneWordCounts.set(questionId, currentWords);
      return this.recordEvent(
        'keystroke_milestone',
        `Progress on ${questionLabel}`,
        `Wrote ${currentWords} words in ${questionLabel}`,
        'normal',
        {
          questionId,
          questionLabel,
          wordCount: currentWords,
          inputType,
        },
      );
    }

    return null;
  }

  public logClipboardActivity(
    type: 'copy' | 'cut' | 'paste',
    details: ClipboardActivityDetails,
  ): ForensicEvent {
    const { text, locationLabel, answerId, answerStart, inputType, wasBlocked, isTrusted } = details;
    const copyEvents = [
      ...(this.mostRecentClipboardCopy ? [this.mostRecentClipboardCopy] : []),
      ...this.events.filter((event) => event.type === 'clipboard_copy'),
    ];
    const latestCopy = type === 'paste'
      ? copyEvents.reduce<ForensicEvent | undefined>(
        (latest, event) => !latest || Date.parse(event.timestamp) > Date.parse(latest.timestamp) ? event : latest,
        undefined,
      )
      : undefined;
    const latestCopyText = latestCopy?.metadata?.clipboardText;
    const usedCopyFallback = type === 'paste'
      && text.length === 0
      && !wasBlocked
      && isTrusted
      && typeof latestCopyText === 'string'
      && latestCopyText.length > 0;
    const capturedText = usedCopyFallback
      ? latestCopyText ?? ''
      : text;
    const matchingCopy = type === 'paste' && capturedText.length > 0
      ? copyEvents.reduce<ForensicEvent | undefined>((match, event) => {
        if (
          event.type === 'clipboard_copy'
          && typeof event.metadata?.clipboardText === 'string'
          && normalizeClipboardText(event.metadata.clipboardText) === normalizeClipboardText(capturedText)
          && (!match || Date.parse(event.timestamp) >= Date.parse(match.timestamp))
        ) {
          return event;
        }
        return match;
      }, undefined)
      : undefined;
    const sourceLabel = type === 'paste'
      ? usedCopyFallback
        ? `Clipboard payload was empty; content recovered from the most recent in-exam copy at ${latestCopy?.metadata?.sourceLabel || 'an unknown exam location'}`
        : matchingCopy
        ? `Exact normalized match with a copy recorded at ${matchingCopy.metadata?.sourceLabel || 'an unknown exam location'}`
        : 'No matching copy was recorded in the exam portal; source is unknown'
      : locationLabel;
    const action = type === 'copy' ? 'copied' : type === 'cut' ? 'cut' : 'pasted';
    const target = type === 'paste' ? ` into ${locationLabel}` : ` from ${locationLabel}`;
    const status = wasBlocked ? ' The browser blocked the operation.' : '';

    const event = this.recordEvent(
      type === 'copy' ? 'clipboard_copy' : type === 'cut' ? 'clipboard_cut' : 'clipboard_paste',
      `${type === 'copy' ? 'Copy' : type === 'cut' ? 'Cut' : 'Paste'} activity recorded`,
      `Examinee ${action} ${countWords(capturedText)} words (${capturedText.length} characters)${target}.${usedCopyFallback ? ' Clipboard payload was unavailable; content was recovered from the most recent in-exam copy.' : ''}${status}`,
      wasBlocked ? 'warning' : 'info',
      {
        clipboardText: capturedText,
        clipboardCaptureSource: usedCopyFallback ? 'recent_in_exam_copy' : 'paste_event',
        charCount: capturedText.length,
        wordCount: countWords(capturedText),
        sourceLabel,
        locationLabel,
        answerId,
        answerStart,
        matchedCopyEventId: matchingCopy?.id,
        inputType,
        wasBlocked,
        isTrusted,
      },
    );
    if (type === 'copy' && capturedText.length > 0) {
      this.mostRecentClipboardCopy = event;
    }
    return event;
  }

  public logJoin(studentName: string, regNumber?: string): ForensicEvent {
    // Avoid duplicate join logs within 30 seconds
    const existingRecentJoin = this.events.find(
      (e) => (e.type === 'join' || e.type === 'reconnect') &&
      Date.now() - new Date(e.timestamp).getTime() < 30000,
    );
    if (existingRecentJoin) return existingRecentJoin;

    const hasAnyJoin = this.events.some((e) => e.type === 'join');
    if (!hasAnyJoin) {
      return this.recordEvent(
        'join',
        'Joined Exam Room',
        `Authenticated examinee ${studentName}${regNumber ? ` (${regNumber})` : ''} entered secure exam room.`,
        'normal',
      );
    } else {
      return this.recordEvent(
        'reconnect',
        'Reconnected to Exam Room',
        `Examinee session restored and synchronized.`,
        'info',
      );
    }
  }

  public logAppSwitch(appName: string, isPermitted: boolean): ForensicEvent {
    return this.recordEvent(
      isPermitted ? 'app_switch' : 'window_blur',
      isPermitted ? `Exam window hidden — permitted app may be open (${appName})` : 'Window Focus Lost',
      isPermitted
        ? `The exam window became hidden. Configured permitted application(s): ${appName}. The browser cannot identify which application received focus.`
        : `Exam window lost focus (outside permitted boundaries).`,
      isPermitted ? 'info' : 'warning',
      { appName },
    );
  }

  public logAppReturn(durationSeconds: number, appName: string): ForensicEvent {
    return this.recordEvent(
      'app_switch',
      `Exam window restored — permitted app may have closed (${appName})`,
      `The exam window regained focus after ${durationSeconds}s. The browser cannot identify which application was previously active.`,
      'normal',
      { appName, durationSeconds },
    );
  }

  public logFileUploadStarted(fileName: string, fileSize?: number): ForensicEvent {
    return this.recordEvent(
      'file_upload_started',
      'External solution file upload started',
      `Examinee started uploading ${fileName}.`,
      'info',
      { fileName, fileSize },
    );
  }

  public logFileAttach(fileName: string, fileSize?: number): ForensicEvent {
    const sizeKb = fileSize ? `${Math.round(fileSize / 1024)} KB` : undefined;
    return this.recordEvent(
      'file_attach',
      `Solution File Attached (${fileName})`,
      `Examinee uploaded solution attachment: ${fileName}${sizeKb ? ` (${sizeKb})` : ''}.`,
      'info',
      { fileName, fileSize },
    );
  }

  public logWhisperReceived(senderName: string, message: string): ForensicEvent {
    const snippet = message.length > 50 ? `${message.substring(0, 47)}...` : message;
    return this.recordEvent(
      'proctor_whisper_received',
      `Received Private Whisper from ${senderName}`,
      `"${snippet}"`,
      'info',
    );
  }

  public logBroadcastReceived(senderName: string, message: string): ForensicEvent {
    const snippet = message.length > 50 ? `${message.substring(0, 47)}...` : message;
    return this.recordEvent(
      'proctor_broadcast_received',
      `Received Proctor Broadcast from ${senderName}`,
      `"${snippet}"`,
      'info',
    );
  }

  public logSubmissionConfirmed(totalWords: number, fileName?: string): ForensicEvent {
    return this.recordEvent(
      'submission_completed',
      'Final Submission Confirmed',
      `Exam completed with ${totalWords} total words written${fileName ? ` and solution file ${fileName} attached.` : '.'}`,
      'normal',
      { wordCount: totalWords, fileName },
    );
  }
}
