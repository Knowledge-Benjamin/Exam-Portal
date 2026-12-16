using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net.Http.Json;
using System.Text.Json;

internal sealed record PermittedProcess(string Executable, string? Path, string? Title);
internal sealed record AllowedApp(string Executable, string? Path, string Title);
internal sealed record PairResponse(string Token, string ApiBaseUrl, List<PermittedProcess> PermittedProcesses);
internal sealed record AgentEvent(
    string Id,
    string Type,
    string Timestamp,
    string Title,
    string Description,
    string Severity,
    Dictionary<string, object?> Metadata);

internal static class Program
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private static readonly ConcurrentQueue<AgentEvent> EventQueue = new();
    private static readonly ConcurrentDictionary<string, long> RecentFileChanges = new(StringComparer.OrdinalIgnoreCase);
    private static readonly ConcurrentDictionary<int, byte> ProcessAccessWarnings = new();
    private static readonly ConcurrentDictionary<int, (string Executable, string Title)> RunningApps = new();
    private static readonly List<FileSystemWatcher> Watchers = [];
    private static HttpClient? _client;
    private static int _queuedEvents;
    private static int _sendingEvents;

    private static async Task<int> Main()
    {
        Console.WriteLine("Exam Portal Windows Activity Agent (user-mode)");
        Console.WriteLine("Monitors configured app process names and file changes in Documents, Desktop, and Downloads.");
        Console.WriteLine("File changes are NOT attributed to an application; file contents are never read.");
        Console.Write("API base URL shown in the exam room: ");
        var apiBaseUrl = Console.ReadLine()?.Trim();
        Console.Write("8-digit pairing code: ");
        var code = Console.ReadLine()?.Trim();
        if (string.IsNullOrWhiteSpace(apiBaseUrl) || string.IsNullOrWhiteSpace(code))
        {
            Console.Error.WriteLine("An API base URL and pairing code are required.");
            return 2;
        }

        PairResponse pairing;
        using (var pairingClient = new HttpClient { Timeout = TimeSpan.FromSeconds(15) })
        {
            try
            {
                var pairUri = new Uri(new Uri(apiBaseUrl.TrimEnd('/') + "/"), "seb/forensics/agent-pair");
                using var response = await pairingClient.PostAsJsonAsync(pairUri, new { code }, JsonOptions);
                if (!response.IsSuccessStatusCode)
                {
                    Console.Error.WriteLine($"Pairing failed: {(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");
                    return 3;
                }

                pairing = await response.Content.ReadFromJsonAsync<PairResponse>(JsonOptions)
                    ?? throw new InvalidOperationException("The server returned an empty pairing response.");
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine($"Could not pair with the exam server: {ex.Message}");
                return 4;
            }
        }

        _client = new HttpClient
        {
            BaseAddress = new Uri(pairing.ApiBaseUrl.TrimEnd('/') + "/"),
            Timeout = TimeSpan.FromSeconds(15),
        };
        _client.DefaultRequestHeaders.Authorization =
            new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", pairing.Token);

        var allowed = pairing.PermittedProcesses
            .Where(item => !string.IsNullOrWhiteSpace(item.Executable))
            .Select(item => new AllowedApp(
                Path.GetFileNameWithoutExtension(item.Executable),
                item.Path,
                string.IsNullOrWhiteSpace(item.Title) ? item.Executable : item.Title!))
            .ToArray();
        if (allowed.Length == 0)
        {
            Console.Error.WriteLine("The exam server did not provide any permitted Windows applications.");
            return 5;
        }

        var roots = GetWatchRoots();
        if (roots.Count == 0)
        {
            Console.Error.WriteLine("No monitored user folders were found; file-change observations will not be available.");
        }
        foreach (var root in roots)
        {
            try
            {
                var watcher = new FileSystemWatcher(root.Path)
                {
                    IncludeSubdirectories = true,
                    NotifyFilter = NotifyFilters.FileName | NotifyFilters.LastWrite | NotifyFilters.Size,
                    InternalBufferSize = 32 * 1024,
                };
                watcher.Created += (_, e) =>
                {
                    if (!Directory.Exists(e.FullPath)) QueueFileChange(root.Name, e.Name, "created");
                };
                watcher.Changed += (_, e) =>
                {
                    if (!Directory.Exists(e.FullPath)) QueueFileChange(root.Name, e.Name, "changed");
                };
                watcher.Renamed += (_, e) =>
                {
                    if (!Directory.Exists(e.FullPath)) QueueFileChange(root.Name, e.Name, "renamed");
                };
                watcher.Error += (_, e) => QueueEvent(
                    "agent_status",
                    "File-change monitoring gap",
                    $"A file watcher reported an overflow or error in {root.Name}; some changes may not have been observed.",
                    "warning",
                    new() { ["directory"] = root.Name, ["error"] = e.GetException().GetType().Name });
                watcher.EnableRaisingEvents = true;
                Watchers.Add(watcher);
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine($"Could not monitor {root.Name}: {ex.Message}");
            }
        }

        QueueEvent(
            "agent_status",
            "Windows monitoring started",
            "User-mode monitoring started. File activity is limited to common user folders and is not attributed to an application.",
            "info",
            new()
            {
                ["permittedExecutables"] = allowed.Select(item => item.Executable + ".exe").ToArray(),
                ["monitoredDirectories"] = roots.Select(root => root.Name).ToArray(),
                ["elevation"] = "not-elevated",
            });

        using var senderCancellation = new CancellationTokenSource();
        var sender = SendEventsAsync(senderCancellation.Token);
        Console.WriteLine("Monitoring is active. Keep this window open until the exam is submitted.");
        Console.WriteLine("Press Enter to stop monitoring.");

        var initial = GetPermittedProcesses(allowed);
        foreach (var (pid, app) in initial)
        {
            RunningApps[pid] = app;
            QueueProcessEvent("permitted_app_observed", app.Executable, app.Title, pid,
                "The permitted app was already running when monitoring began.");
        }

        using var cancellation = new CancellationTokenSource();
        var poller = MonitorProcessesAsync(allowed, cancellation.Token);
        Console.ReadLine();
        cancellation.Cancel();
        try { await poller; } catch (OperationCanceledException) { }
        foreach (var watcher in Watchers) watcher.Dispose();
        QueueEvent("agent_status", "Windows monitoring stopped", "User-mode monitoring stopped.", "info", new());
        await FlushEventsAsync(TimeSpan.FromSeconds(5));
        senderCancellation.Cancel();
        _client.Dispose();
        try { await sender; } catch (OperationCanceledException) { }
        return 0;
    }

    private static List<(string Name, string Path)> GetWatchRoots()
    {
        var candidates = new[]
        {
            ("Documents", Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments)),
            ("Desktop", Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory)),
            ("Downloads", Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads")),
        };
        return candidates
            .Where(item => !string.IsNullOrWhiteSpace(item.Item2) && Directory.Exists(item.Item2))
            .GroupBy(item => item.Item2, StringComparer.OrdinalIgnoreCase)
            .Select(group => group.First())
            .Select(item => (item.Item1, item.Item2))
            .ToList();
    }

    private static Dictionary<int, (string Executable, string Title)> GetPermittedProcesses(AllowedApp[] allowed)
    {
        var found = new Dictionary<int, (string Executable, string Title)>();
        var sessionId = Process.GetCurrentProcess().SessionId;
        foreach (var process in Process.GetProcesses())
        {
            try
            {
                if (process.Id == Environment.ProcessId) continue;
                var processName = process.ProcessName;
                var permitted = allowed.FirstOrDefault(item =>
                    string.Equals(processName, item.Executable, StringComparison.OrdinalIgnoreCase));
                if (permitted is null || process.SessionId != sessionId) continue;
                if (!MatchesConfiguredPath(process, permitted.Path)) continue;
                found[process.Id] = (processName + ".exe", permitted.Title);
                ProcessAccessWarnings.TryRemove(process.Id, out _);
            }
            catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception or NotSupportedException)
            {
                if (ProcessAccessWarnings.TryAdd(process.Id, 0))
                    Console.Error.WriteLine($"Could not inspect process {process.Id}: {ex.Message}");
            }
            finally
            {
                process.Dispose();
            }
        }
        return found;
    }

    private static bool MatchesConfiguredPath(Process process, string? configuredPath)
    {
        if (string.IsNullOrWhiteSpace(configuredPath)) return true;
        try
        {
            var actualPath = process.MainModule?.FileName;
            if (string.IsNullOrWhiteSpace(actualPath)) return false;
            var expected = Environment.ExpandEnvironmentVariables(configuredPath.Trim());
            if (File.Exists(expected))
                return string.Equals(Path.GetFullPath(actualPath), Path.GetFullPath(expected), StringComparison.OrdinalIgnoreCase);
            var directory = Path.GetFullPath(expected);
            if (!directory.EndsWith(Path.DirectorySeparatorChar))
                directory += Path.DirectorySeparatorChar;
            return Path.GetFullPath(actualPath).StartsWith(directory, StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception or ArgumentException or NotSupportedException)
        {
            if (ProcessAccessWarnings.TryAdd(process.Id, 0))
                Console.Error.WriteLine($"Could not verify the configured path for process {process.Id}: {ex.Message}");
            return false;
        }
    }

    private static async Task MonitorProcessesAsync(AllowedApp[] allowed, CancellationToken cancellationToken)
    {
        while (!cancellationToken.IsCancellationRequested)
        {
            var current = GetPermittedProcesses(allowed);
            foreach (var (pid, app) in current)
            {
                if (!RunningApps.TryAdd(pid, app)) continue;
                QueueProcessEvent("permitted_app_opened", app.Executable, app.Title, pid,
                    "A process matching an exam-permitted application was observed starting.");
            }

            foreach (var (pid, app) in RunningApps.ToArray())
            {
                if (current.ContainsKey(pid)) continue;
                if (!RunningApps.TryRemove(pid, out _)) continue;
                QueueProcessEvent("permitted_app_closed", app.Executable, app.Title, pid,
                    "A process matching an exam-permitted application was observed exiting.");
            }
            await Task.Delay(TimeSpan.FromSeconds(1), cancellationToken);
        }
    }

    private static void QueueProcessEvent(string type, string executable, string title, int pid, string description)
    {
        QueueEvent(type, $"{title} {(type == "permitted_app_closed" ? "closed" : "opened or detected")}",
            description, "info", new()
            {
                ["executable"] = executable,
                ["processId"] = pid,
            });
    }

    private static void QueueFileChange(string directory, string? relativePath, string action)
    {
        if (string.IsNullOrWhiteSpace(relativePath)) return;
        var fileName = Path.GetFileName(relativePath);
        if (string.IsNullOrWhiteSpace(fileName) || fileName.StartsWith("~$", StringComparison.Ordinal)) return;
        var extension = Path.GetExtension(fileName);
        if (extension.Equals(".tmp", StringComparison.OrdinalIgnoreCase)
            || extension.Equals(".temp", StringComparison.OrdinalIgnoreCase)
            || extension.Equals(".swp", StringComparison.OrdinalIgnoreCase)
            || extension.Equals(".lock", StringComparison.OrdinalIgnoreCase)) return;

        var key = directory + "\\" + relativePath;
        var now = Environment.TickCount64;
        if (RecentFileChanges.TryGetValue(key, out var previous) && now - previous < 1500) return;
        RecentFileChanges[key] = now;
        if (RecentFileChanges.Count > 2000)
        {
            foreach (var item in RecentFileChanges)
                if (now - item.Value > 60_000) RecentFileChanges.TryRemove(item.Key, out _);
        }

        var activeApps = RunningApps.Values.Select(app => app.Executable).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        QueueEvent(
            "file_change_observed",
            "File-system change observed (source unknown)",
            $"A file was {action} in {directory}. User-mode monitoring cannot determine which process caused this change.",
            "info",
            new()
            {
                ["fileName"] = fileName,
                ["directory"] = directory,
                ["changeAction"] = action,
                ["attribution"] = "unattributed",
                ["permittedAppsRunning"] = activeApps,
            });
    }

    private static void QueueEvent(string type, string title, string description, string severity, Dictionary<string, object?> metadata)
    {
        if (Interlocked.Increment(ref _queuedEvents) > 500)
        {
            Interlocked.Decrement(ref _queuedEvents);
            Console.Error.WriteLine("Monitoring event queue is full; an event was not queued.");
            return;
        }
        EventQueue.Enqueue(new AgentEvent(
            Guid.NewGuid().ToString(),
            type,
            DateTime.UtcNow.ToString("O"),
            title,
            description,
            severity,
            metadata));
    }

    private static async Task SendEventsAsync(CancellationToken cancellationToken)
    {
        while (!cancellationToken.IsCancellationRequested)
        {
            if (!EventQueue.TryDequeue(out var item))
            {
                await Task.Delay(250, cancellationToken);
                continue;
            }
            Interlocked.Increment(ref _sendingEvents);
            Interlocked.Decrement(ref _queuedEvents);
            try
            {
                var sent = false;
                for (var attempt = 1; attempt <= 3 && !sent; attempt++)
                {
                    try
                    {
                        using var response = await _client!.PostAsJsonAsync("seb/forensics/native-event", item, JsonOptions);
                        sent = response.IsSuccessStatusCode;
                        if (!sent)
                        {
                            var responseBody = await response.Content.ReadAsStringAsync();
                            Console.Error.WriteLine($"Could not persist {item.Type}: {(int)response.StatusCode} {responseBody}");
                        }
                    }
                    catch (Exception ex)
                    {
                        Console.Error.WriteLine($"Could not send {item.Type}: {ex.Message}");
                    }
                    if (!sent && attempt < 3) await Task.Delay(TimeSpan.FromSeconds(attempt));
                }
                if (!sent) Console.Error.WriteLine($"Event {item.Id} was not persisted after three attempts.");
            }
            finally
            {
                Interlocked.Decrement(ref _sendingEvents);
            }
        }
    }

    private static async Task FlushEventsAsync(TimeSpan timeout)
    {
        var stopAt = DateTime.UtcNow + timeout;
        while ((_queuedEvents > 0 || _sendingEvents > 0) && DateTime.UtcNow < stopAt)
            await Task.Delay(100);
    }
}
