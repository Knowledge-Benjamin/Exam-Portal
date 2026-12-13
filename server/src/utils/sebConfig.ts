import { generateConfigKey, generateLegacyConfigKey } from './sebKey';

type PermittedProcessSetting = {
  executable: string;
  path?: string;
  title?: string;
  allowUserToChooseApp?: boolean;
  os?: number;
  autostart?: boolean;
  identifier?: string;
  originalName?: string;
};

type NormalizedPermittedProcess = {
  active: true;
  allowManualStart: true;
  allowUserToChooseApp: boolean;
  arguments: string[];
  autostart: boolean;
  executable: string;
  iconInTaskbar: true;
  identifier: string;
  originalName: string;
  os: number;
  path: string;
  runInBackground: false;
  strongKill: true;
  title: string;
  windowHandlingMethod: 1;
};

type ExamSEBSettings = {
  gateUrl: string;
  allowFileUpload: boolean | null;
  sebSettings: unknown;
};

export function createExamSEBConfig({ gateUrl, allowFileUpload, sebSettings }: ExamSEBSettings) {
  const settings = (sebSettings ?? {}) as Record<string, unknown>;

  const config: Record<string, unknown> = {
    startURL: gateUrl,
    sendBrowserExamKey: true,
    browserExamKeyAllowedURLFilter: `${new URL(gateUrl).origin}/*`,
    allowedDisplays: settings.allowedDisplays ?? 1,
    internalDisplayOnly: settings.internalDisplayOnly ?? true,
    allowQuit: settings.allowQuit ?? true,
    quitURLConfirm: settings.quitURLConfirm ?? true,
    showTaskBar: settings.showTaskBar ?? true,
    taskBarHeight: settings.taskBarHeight ?? 40,
    showTime: settings.showTime ?? true,
    showInputLanguage: settings.showInputLanguage ?? true,
    enableBrowserWindowToolbar: false,
    allowPreferencesWindow: false,
    browserWindowAllowReload: settings.browserWindowAllowReload ?? true,
    newBrowserWindowAllowReload: true,
    newBrowserWindowByLinkPolicy: 2,
    openLinksInSameWindow: false,
    allowSwitchToApplications:
      Array.isArray(settings.permittedProcesses) && settings.permittedProcesses.length > 0,
    allowFlashFullscreen: false,
    allowDownUploads: Boolean(allowFileUpload),
    allowUploads: Boolean(allowFileUpload),
    allowDownloads: false,
    chooseFileToUploadPolicy: 0,
    allowSpellCheck: settings.allowSpellCheck ?? false,
    allowDictionaryLookup: settings.allowDictionaryLookup ?? false,
    examSessionClearCookiesOnEnd: true,
    enableJava: false,
    enablePlugIns: true,
    hashedQuitPassword: settings.hashedQuitPassword ?? '',
    cryptoIdentity: '',
    configFileEncryptionType: 0,
    URLFilterEnable: settings.URLFilterEnable ?? false,
    URLFilterEnableContentFilter: false,
    monitorProcesses: true,
  };

  const rawProcesses = Array.isArray(settings.permittedProcesses)
    ? settings.permittedProcesses as PermittedProcessSetting[]
    : [];

  const permittedProcesses: NormalizedPermittedProcess[] = rawProcesses.map((process) => {
    const isWindows = process.os === 1 || (
      process.os === undefined
      && (!process.executable || process.executable.toLowerCase().endsWith('.exe') || !process.executable.includes('/'))
    );
    const os = process.os !== undefined ? process.os : (isWindows ? 1 : 0);

    return {
      active: true,
      allowManualStart: true,
      allowUserToChooseApp: process.allowUserToChooseApp !== false,
      arguments: [],
      autostart: process.autostart !== false,
      executable: process.executable,
      iconInTaskbar: true,
      identifier: process.identifier || process.executable.replace(/\.[^/.]+$/, ''),
      originalName: process.originalName ?? (
        process.executable.toLowerCase() === 'code.exe' ? 'electron.exe' : process.executable
      ),
      os,
      path: (process.path ?? '').replace(/&#x5c;/gi, '\\'),
      runInBackground: false,
      strongKill: true,
      title: process.title ?? process.executable,
      windowHandlingMethod: 1,
    };
  });

  const legacyConfig = { ...config };
  delete legacyConfig.monitorProcesses;
  const legacyProcesses = permittedProcesses.map(({ arguments: _arguments, ...process }) => process);
  const configWithProcesses = { ...config, permittedProcesses };
  const configWithPlistProcesses = permittedProcesses.length > 0
    ? configWithProcesses
    : config;

  return {
    config,
    permittedProcesses,
    configKey: generateConfigKey(configWithPlistProcesses),
    previousConfigKey: generateConfigKey(configWithProcesses),
    legacyConfigKey: generateLegacyConfigKey({ ...legacyConfig, permittedProcesses: legacyProcesses }),
  };
}
