Exam Portal Windows Activity Agent

Purpose
- Observes process start/exit for Windows applications permitted by the active exam.
- Observes create/change/rename notifications under the current user's Documents, Desktop, and Downloads folders.
- Does not require administrator privileges and never reads file contents.
- File-system events are explicitly unattributed. A permitted application being open at the same time is context only, not proof it caused the change.

Build a user-mode executable
1. Install the .NET 8 SDK on the build machine.
2. From this directory, run:
   dotnet publish .\ExamPortal.WindowsAgent.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -o .\publish
3. Distribute ExamPortal.WindowsAgent.exe through the school's trusted channel. Sign it with the school's code-signing certificate before student deployment.

Student use
1. In the active exam room, select "Pair Windows monitor".
2. Start the school-provided agent and enter the API URL and one-use pairing code shown in the exam room.
3. Keep the console window open during the exam. Press Enter to stop it after the exam is submitted.

Limits
- Process state is sampled once per second; short-lived processes can be missed.
- Matching uses the permitted executable name and, when configured, its path. Process paths unavailable to the current user are not reported.
- File changes outside Documents, Desktop, and Downloads are not observed. Some protected or inaccessible subfolders may not be watched.
- FileSystemWatcher can overflow or miss events; the agent reports watcher errors.
- File names and folder category are sent to the exam audit; file contents and full paths are not.
- The pairing code expires after five minutes and can be used once. The scoped agent token is held in memory and expires after nine hours.
- User-mode telemetry can be stopped or modified by the examinee and is not tamper-proof evidence.
