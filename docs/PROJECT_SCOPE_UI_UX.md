# Exam Portal — Project Scope & UI/UX

**Product:** Multitech Exam Portal  
**Document status:** Current-state scope, based on the client routes and page behavior in this repository  
**Reviewed:** 1 December 2026

## 1. Product summary

The Exam Portal is an examination authoring, delivery, invigilation, and grading application for Multitech Business School. It connects lecturer and administrator workflows with the Multitech ERP/student portal and Safe Exam Browser (SEB). Students use the student portal or a provided SEB configuration to verify access and enter an exam; staff use the Exam Portal to prepare the paper, deploy and monitor it, and review submissions.

The current frontend has **11 routed page screens**: eight staff dashboard screens, one staff sign-in screen, and two student exam screens. The root path redirects to the dashboard. Loading, error, empty, editing, and modal states are part of those screens and are not counted as separate routes.

## 2. Problem the system solves

Exam delivery commonly spans separate tools and manual steps: preparing a paper, distributing secure access, confirming who has joined, keeping track of time and connectivity, collecting responses/files, and grading submissions. This makes it difficult to maintain a consistent, auditable process—especially for timed assessments and computer-lab exams.

The portal brings those steps into one workflow:

- Create and schedule exams linked to course units.
- Deliver questions as interactive questions or as a PDF with answer fields.
- Configure SEB restrictions and student file-upload policy.
- Publish and synchronize student access, provide a lab `.seb` configuration, and verify student entry.
- Monitor the live session, message examinees, and inspect activity events.
- Collect, download, review, and mark submissions.
- Retain exam lifecycle and account settings in a staff dashboard.

The portal supports exam administration and records exam activity. It should not be represented as guaranteeing that cheating is impossible: browser/device controls and activity signals are enforcement and review aids, not proof of misconduct.

## 3. Goals, users, and boundaries

### Goals

1. Make assessment setup understandable and repeatable.
2. Provide secure, time-bounded student access to an exam session.
3. Give invigilators timely visibility into participation and session events.
4. Preserve candidate answers and submitted files for review and grading.
5. Connect exam activity to institutional course and student workflows.

### User groups

| User | Primary needs |
|---|---|
| Lecturer / teacher | Create and configure assessments, publish, monitor, review answers, download artifacts, assign marks and feedback. |
| Administrator | Perform lecturer tasks and manage staff/institutional accounts. |
| Student / examinee | Verify identity/access, complete the assessment, attach permitted work, receive invigilator notices, and submit. |
| Invigilator | Observe live participation and activity, send a hall-wide notice or private message, and open submissions. In the current UI this work is performed through staff exam-monitoring screens. |
| ERP / student portal | Provide course/student context and act as the external student-facing launch point for exam access. |

### In scope

- Staff authentication and account profile/password management.
- Exam creation, question/paper setup, configuration, publication, lifecycle actions, and archival.
- Course catalog lookup, ERP/portal synchronization, SEB configuration generation/download, and student entry verification.
- Live participant monitoring, notices, activity/forensics review, submission access, and marking.
- Optional student solution-file uploads and staff downloads.

### Outside the Exam Portal UI / external dependencies

- Student course enrollment, student account administration, and the primary student portal experience.
- Installing, provisioning, or guaranteeing correct operation of SEB on student devices or lab computers.
- ERP course/student record maintenance and the external portal’s login/PIN issuance experience.
- Official institutional grading policy, appeals, grade approval, and final grade publication unless separately implemented in the connected system.
- Automated answer marking beyond the submission mark/feedback workflow shown in this client.

## 4. Screen inventory

Screen names and route patterns below follow the client router in `client/src/main.tsx`. The `:id` and `:token` segments are runtime identifiers, not separate screens.

| # | Screen | Route | Main user and purpose | Key tasks |
|---:|---|---|---|---|
| 1 | Staff sign-in | `/login` | Lecturer or administrator authenticates. | Enter email/password, show/hide password, sign in, return to a protected page after authentication. |
| 2 | Assessment dashboard | `/dashboard` | Staff overview and exam entry point. | View status totals; filter all/active/draft/closed/archived; search by title/course code; page through results; create, open, archive/restore, or delete an exam; navigate to monitor, builder, or submissions. |
| 3 | Create assessment | `/dashboard/exams/create` | Staff defines the initial assessment configuration. | Select or type a course code; enter title/instructions; select assessment type/weight and delivery format; set schedule/duration; configure SEB and file-upload options; create draft and proceed to builder. |
| 4 | Exam builder | `/dashboard/exams/:id/builder` | Staff prepares question content and response fields. | Upload/replace PDF (PDF mode); create short-answer, long-answer, or multiple-choice questions; set marks/options; delete questions; set optional SEB config key; continue to review. Closed exams are read-only. |
| 5 | Exam overview / review & publish | `/dashboard/exams/:id` | Staff reviews and manages one exam. | Review details/stats/security settings; edit allowed details and SEB settings; publish, close, or republish subject to status/availability; generate/download `.seb`; synchronize portal; inspect/copy/regenerate access token; go to monitor, builder, or submissions. |
| 6 | Live exam monitor | `/dashboard/exams/:id/monitor` | Staff/invigilator observes an active session. | View live counts, timer and socket status; search/filter examinees; inspect online/offline and last-seen status; refresh; broadcast to all or whisper to one connected student; open submissions. |
| 7 | Submissions and marking | `/dashboard/exams/:id/submissions` | Lecturer reviews candidate work. | Select a candidate; inspect answers or forensics timeline; download uploaded file or answer-sheet PDF; enter marks and optional teacher note; save marks for finalized submissions. |
| 8 | Account settings | `/dashboard/settings` | Authenticated staff manages their account and integrations. | Edit name/email; change password; connect Google Drive; configure Drive service-account email, folder, and key. |
| 9 | User management | `/dashboard/users` | Administrator manages institutional accounts. | View users; create an account with name, email, password, and role (lecturer, administrator, or student). The sidebar only shows this link to admins; backend authorization must also enforce the role. |
| 10 | Exam verification / join | `/exam-join/:token` | Student enters a specific exam access flow. | Verify with a six-digit student-portal PIN or with name and registration number; correct validation errors; continue to the exam after verification. |
| 11 | Secure exam room | `/exam/:id` | Verified student completes the exam. | View instructions/paper/questions; navigate questions; enter answers; monitor time/autosave/proctor notices; optionally upload a solution file; submit before time ends or follow the configured time-expiry flow. |

### Shared and non-routed UI states

- **Staff dashboard shell:** collapsible sidebar, user identity/role, sign out, and optional ERP links.
- **Redirect and access states:** `/` redirects to `/dashboard`; unauthenticated staff are sent to `/login`; a student account entering the staff dashboard sees an access notice and sign-out action.
- **Error/404 screen:** router-level error fallback for failed routes and unknown paths.
- **Loading and empty states:** displayed while data loads or where there are no exams, examinees, submissions, or questions.
- **Inline/modal states:** add-user dialog, proctor broadcast/whisper dialog, inline exam/security editing, question form, upload/retry feedback, and confirmation prompts for consequential actions.

## 5. End-to-end user flows

### A. Staff sign-in and navigation

1. Staff opens `/login` or a protected dashboard URL.
2. Enters email and password; may toggle password visibility.
3. On success, the session user is stored and staff are sent to the originally requested protected route, or `/dashboard`.
4. On failure, the sign-in form shows an error and remains available for retry.
5. Staff uses the sidebar to reach dashboard, create exam, settings, and (admins only in the navigation) user management; exam-specific pages are reached from exam cards/workspace navigation.
6. Sign out ends the session and returns to `/login`.
7. A student account trying to enter the staff dashboard receives a student-access notice rather than the staff workspace.

### B. Create and prepare an assessment

1. From dashboard, choose **New Assessment** or **Create Exam**.
2. Select a course from the ERP catalog, search it by code/name/programme, or enter a course code manually if the catalog is unavailable. An ERP-provided course code may be prefilled and locked.
3. Enter the exam title and optional candidate instructions.
4. Choose **Final Examination** or **Continuous Assessment (CAT)**, then confirm the grade weight (defaults are 60% and 40%, respectively).
5. Choose question delivery:
   - **Question Builder:** authored questions will be presented to students.
   - **PDF Question Paper:** upload the paper later in the builder and create corresponding response fields.
6. Set start date/time, duration, and SEB/security settings including allowed displays, permitted processes, and whether student file uploads are enabled.
7. Submit the form. A draft is created and the staff member is directed to the builder.
8. Add content:
   - Add short-answer, long-answer, or multiple-choice prompts, marks, and (for MCQ) answer options; remove an unwanted question if needed.
   - In PDF mode, upload or replace the PDF (10 MB maximum as enforced by the client) and add answer fields that correspond to the paper.
   - Optionally configure the advanced SEB Config Key.
9. Choose **Continue to Review & Publish** to return to the overview.
10. Review the title, schedule, type/weight, content, student access method, SEB settings, file-upload policy, and generated configuration. Test/download the `.seb` file if appropriate.
11. Publish. The UI confirms the action; on success, the exam becomes active and is published/synchronized for student access. If publishing fails, show the error and keep the exam available for correction/retry.

### C. Edit, deploy, and manage an existing assessment

1. Find the exam from dashboard using status tabs/search/pagination, then open its overview.
2. For a non-closed exam, edit title, description, start time, duration, late-join buffer, assessment type/weight, or SEB/file-upload settings and save.
3. Return to the builder to update questions or the PDF where the exam is not closed.
4. For a draft, publish from the overview after review.
5. For an active exam:
   - Re-sync the student portal if needed.
   - Download the lab `.seb` configuration for lab devices.
   - Optionally inspect/copy the gateway URL or regenerate the token. Token regeneration affects existing student configuration; students need the newly generated `.seb` file.
   - Monitor participants and send notices while the exam is running.
   - Close the exam when it should no longer accept candidates.
6. A closed exam has content changes disabled. If republishing is available, republish it; otherwise leave it closed.
7. From dashboard, archive an exam to remove it from the ordinary exam list while preserving it under Archived; restore it from Archived when needed.
8. Delete only when permitted by the system. The UI blocks deleting an active exam and asks for confirmation before permanent deletion.

### D. Student entry and exam completion

1. Student starts from the external student portal (e.g., launch SEB or obtain a session PIN) or a supplied exam link. Exam Portal routes do not provide general exam discovery.
2. If the flow opens the verification screen, choose one of:
   - **Portal PIN:** enter/paste the six numeric digits and submit.
   - **Name & Reg No.:** enter full name and registration number and submit.
3. On failed verification, show a clear reason where available; keep the student on the verification screen so they can retry or contact support.
4. On successful verification, show the verified candidate identity, then navigate to the secure exam room with the exam access token.
5. In the exam room:
   - Read the exam title/instructions and observe the countdown.
   - For interactive exams, select a question and enter an answer; for PDF exams, read the paper and use the freeform answer sheet.
   - Answers are locally cached and synchronized through the live exam connection; show connection/autosave state and last-saved time.
   - Observe question completion/progress indicators and any proctor notice.
   - If file upload is enabled, choose an allowed solution file, review selection, upload, and confirm the attached file; correct upload errors before final submission.
6. Choose **Submit Exam**. Confirm the irreversible action. If confirmed, send answers and activity data, clear the local answer draft, show success, and end the exam experience. If submission fails, retain the work and allow retry.
7. When the server's timer/forced-submit event ends the session, submit the current answers/activity data, show the reason/status, and exit the room.
8. If the exam was already submitted or access is invalid, show a clear completed/restricted state instead of the active editor.

### E. Invigilate a live session

1. Open an active exam and choose its monitor view.
2. Confirm socket connection state and timer; use refresh if data needs reloading.
3. Review online, total joined, submitted, and offline counts.
4. Search the roster by name or registration number; filter all/online/offline.
5. To contact all current examinees, open **Broadcast to All**, choose a preset or enter an announcement, choose standard/urgent priority, and send.
6. To contact one online examinee, choose **Whisper** on that row, select a preset or compose a private message, choose priority, and send.
7. Review the audit feed for joins/leaves, reconnections, submissions, broadcasts, whispers, and reported activity.
8. Choose **View** to open submissions for the exam.
9. If the live connection drops, the UI shows reconnecting status; the invigilator can refresh and should avoid treating missing real-time data as proof that no activity occurred.

### F. Review and mark submissions

1. Open submissions for an exam from the dashboard, overview, or monitor.
2. Select a candidate. The UI shows their identity, status, submission time, and mark state.
3. Review answers (including sanitized rich text for long/freeform answers) or switch to the visual activity/forensics timeline.
4. Download the candidate's uploaded file if one exists, or generate/download the answer-sheet PDF.
5. Enter a mark within the displayed total-possible-marks range and optional teacher feedback.
6. Save marks. Marking is enabled only for finalized submissions; incomplete work remains view-only for this action.
7. Repeat for other candidates. Realtime status can distinguish working/left/idle from submitted and marking-needed states.

### G. Account, integration, and user administration

**Profile/password**
1. Open Settings.
2. Update full name/email and save; verify success/error feedback.
3. To change password, enter current password, new password, and confirmation. Resolve mismatch or policy errors, then save.

**Google Drive**
1. In Settings, connect Google Drive using the authorization action and complete the external OAuth flow.
2. Return to Settings and confirm the connection state.
3. Optionally enter service-account email, Drive folder ID, and PEM private key, then save configuration. Invalid PEM formatting must be corrected before saving.

**User accounts (administrator)**
1. Open User Management.
2. Choose **Add New User**, enter full name/email/password, and select lecturer, administrator, or student role.
3. Create the account. On success, close the dialog and refresh the table; on error, keep the form available with feedback.

## 6. Core business rules and system behavior

- **Exam lifecycle:** draft → active/published → closed; closed exams are read-only in the builder. Republish is offered only for closed exams when the backend indicates it is available.
- **Course integration:** course catalog loading is external; manual course code entry is available when it cannot be loaded.
- **Assessment defaults:** final exam defaults to 60% and coursework/CAT to 40%; staff can set a weight within the UI's 1–100 range.
- **Timing:** creation requires a start time and duration (5–480 minutes in the UI). Overview also exposes a late-join buffer (0–30 minutes).
- **Content:** question types are short answer, long answer, and multiple choice. PDF paper mode can also include response fields. MCQ options are editable; at least two are required in the form.
- **File uploads:** student file uploads are optional per exam; the client blocks executable/script extensions and files over 50 MB. Server-side validation remains authoritative. PDF question-paper upload is limited to 10 MB in the builder.
- **Exam access:** students verify through a token-specific join flow using either a portal PIN or name/registration number; the external portal and SEB launch setup are dependencies.
- **Answer recovery:** client draft answers are stored locally and reconciled with server answers; the room displays live save/connection feedback. A page refresh/close warns while the exam is active.
- **Exam integrity:** the client requests fullscreen, blocks or records selected keyboard/clipboard/context-menu actions, detects tab visibility changes, and emits activity/forensics events. Device/browser policies and allowed applications vary by exam configuration.
- **Communications:** live broadcasts target connected examinees; whispers target a selected connected participant; messages support standard or urgent priority and preset text.
- **Marking:** the submission UI captures an overall mark and optional note, rather than per-question marks in the visible flow. Only finalized work can be marked.
- **Role boundary:** the frontend presents the staff dashboard to authenticated non-student accounts, and hides user management navigation unless the user is an admin. Backend authorization is required for every privileged API/action; client visibility is not an authorization control.

## 7. UI/UX principles and interaction requirements

1. **Make status explicit.** Use consistent, text-labelled states for draft, active, closed, archived, online/offline, connected/reconnecting, saved/unsaved, and submitted/marking-needed. Do not rely on color alone.
2. **Guide multi-step setup.** Preserve the create → build → review/publish sequence and show which step is complete/current. Keep navigation between steps obvious and make unsaved edits clear.
3. **Protect irreversible actions.** Confirm submit, close, delete, token regeneration, and other consequential transitions; state the effect before confirmation. Prevent accidental double-submit while a request is pending.
4. **Give actionable errors.** Keep user input when requests fail, identify the affected field/action, and offer retry where safe. Distinguish an empty result from a failed load.
5. **Support exam-time focus.** Keep timer, save/connection state, submission action, question progress, and proctor notices visible without obscuring answer content. Ensure low-time states remain readable and accessible.
6. **Design for constrained environments.** The student room should work at common laptop/tablet widths and on supported lab devices; avoid relying on hover, pointer precision, or color-only cues. Split-pane controls need keyboard/touch alternatives where feasible.
7. **Respect accessibility.** Use semantic headings/forms/tables, associated labels, keyboard-operable controls, visible focus, meaningful button names, announced status/errors, sufficient contrast, and appropriate dialog focus/escape handling.
8. **Set expectations around security.** Explain when an exam is locked, what file types/limits apply, whether external apps are permitted, and how to recover from a disconnect. Avoid implying that client-side monitoring is infallible.
9. **Protect private data.** Limit student identity, answer, forensic, credential, and integration-key access to authorized roles. Never expose private keys in logs, error text, or generated artifacts.
10. **Keep responsive layouts resilient.** Tables and dashboard cards should remain usable at narrow widths; use intentional overflow behavior rather than clipping controls.

## 8. Non-functional requirements

- **Security:** enforce authentication, role/ownership checks, exam-token validation, input validation, upload allow/deny rules, secure transport, and least-privilege access on the server. Protect secrets and student records.
- **Reliability:** handle transient API/socket failures without discarding answer drafts; make saves/submissions idempotent or safely retryable; clearly indicate stale or offline state.
- **Performance:** load exam pages and large rosters/submissions progressively; keep the live monitor responsive as activity events accumulate.
- **Accessibility:** target WCAG 2.1 AA as a design/verification goal, including keyboard navigation and readable status/error announcements.
- **Auditability:** preserve relevant lifecycle transitions, submission state, and integrity/activity events with timestamps and appropriate access controls.
- **Compatibility:** document and test supported browsers, operating systems, SEB versions, screen configurations, and file formats; deployment requirements are partly external to this client.
- **Privacy and retention:** define retention, deletion, and access policy for submissions, forensic records, exam tokens, uploaded files, and account data.

## 9. Important assumptions, dependencies, and items to confirm

The following should be validated with product owners and institutional stakeholders. They are not fully determined by the visible client behavior:

- Whether all lecturers may manage every exam, or only exams they own/are assigned to.
- Whether student role accounts are meant to sign into this portal or are only created for institutional identity; the staff dashboard explicitly blocks student-role access.
- Whether name/registration-number verification is an approved fallback in production, and what authoritative identity validation it performs.
- Exact join-window, late-entry, auto-submit, pause/extension, and reconnect rules; backend timer behavior is authoritative.
- Whether marking is overall-only or should support per-question scores, rubrics, moderation, and return of feedback to students.
- Whether exam cloning, question reordering/editing, bulk marking/export, accommodations, and grade export are required; these are not obvious in the current page actions.
- Retention and deletion consequences for archived exams, submissions, uploaded files, and forensics.
- Whether file types and size limits shown in the UI match server and institutional policy.
- Required failure recovery and student support process for lost connectivity, SEB launch problems, invalid PIN/token, or a failed submission.
- Whether Google Drive service-account configuration is needed in addition to OAuth, and who is allowed to configure institution-wide storage.

### Current-state product gaps / UX risks visible from the client

- The wildcard route uses a generic error page rather than a dedicated branded 404 experience.
- User Management is hidden from non-admin navigation, but the client route is nested under the general dashboard shell; backend role enforcement is essential.
- Google Drive profile refresh after OAuth currently has a swallowed client-side fetch error; a connection-success message may not prove refreshed account state.
- Several workflows use browser `alert`/`confirm`; consistent in-app accessible dialogs/toasts would improve usability and assistive-technology support.
- The exam room's protected actions are browser/client-side controls and can be affected by browser/device behavior; backend validation and SEB configuration are required.
- There is no visible password-reset flow, staff invitation flow, or student exam-discovery screen in the current routes.

## 10. Success criteria

The project should be considered successful when:

- Authorized staff can create, configure, review, publish, monitor, close, and archive an exam without losing work or encountering ambiguous state.
- Students with valid access can enter through the supported verification path, understand the exam controls, retain answers through supported reconnects, and submit successfully.
- Invigilators can identify connectivity/session status, communicate with the right audience, and access relevant activity history.
- Lecturers can find a candidate submission, understand its status, review answers/files, and save a valid mark and note.
- Role restrictions and sensitive data protections are enforced by the server, not just by hidden UI.
- Representative keyboard-only, screen-reader, mobile/narrow-screen, offline/reconnect, and SEB/lab-device scenarios are tested and documented.

## 11. Source of truth and maintenance

This document describes the current UI observed in:

- `client/src/main.tsx` — routes and shared error fallback.
- `client/src/components/layout/DashboardLayout.tsx` — staff shell, role handling, and navigation.
- `client/src/pages/auth/` — sign-in.
- `client/src/pages/admin/` — dashboard, exam setup/builder/overview, monitor, submissions, settings, and users.
- `client/src/pages/student/` — join verification and exam room.
- `client/src/hooks/` and `client/src/components/` — live connection, monitoring, editor, SEB configuration, proctor messaging, and related interactions.

Update this scope when route-level features, role policy, exam lifecycle, integrations, or student entry/submission behavior changes. Product decisions listed under “Items to confirm” should be recorded as approved requirements before being treated as guaranteed behavior.
