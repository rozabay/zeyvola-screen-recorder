import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { app } from 'electron';
import { DEFAULT_RECORDING_SETUP, readRecordingSetup, type RecordingSetup } from '@zeyvola/protocol';
import { DEFAULT_SETTINGS, LANGS, resolveLang, translate, type AppSettings, type Lang, type Params, type SettingsInfo } from '../shared/i18n';
import { writeFileAtomic } from './fsutil';

let settings: AppSettings = { ...DEFAULT_SETTINGS };
/** The folder the last export was saved to through the save dialog (absolute path). */
let lastExportFolder: string | null = null;
/** The recording setup screen's last choices (null: never saved, the setup starts from the defaults). */
let recordingSetup: RecordingSetup | null = null;
let lang: Lang = 'tr';
const listeners = new Set<(info: SettingsInfo) => void>();
/** Smoke runs keep settings in memory so they never touch the user's settings file. */
let ephemeral = false;

function file(): string {
  return join(app.getPath('userData'), 'settings.json');
}

function systemLocales(): string[] {
  const preferred = app.getPreferredSystemLanguages();
  return preferred.length > 0 ? preferred : [app.getLocale()];
}

export function settingsInfo(): SettingsInfo {
  return { language: settings.language, resolved: lang, system: systemLocales() };
}

export async function loadSettings(opts: { ephemeral?: boolean; language?: AppSettings['language'] } = {}): Promise<void> {
  ephemeral = !!opts.ephemeral;
  if (opts.language) settings = { ...settings, language: opts.language };
  if (!ephemeral) {
    try {
      const raw = JSON.parse(await readFile(file(), 'utf8')) as Partial<AppSettings>;
      const saved = LANGS.find((l) => l === raw.language);
      if (saved || raw.language === 'auto') settings = { ...settings, language: saved ?? 'auto' };
      const folder = (raw as { lastExportFolder?: unknown }).lastExportFolder;
      if (typeof folder === 'string' && isAbsolute(folder)) lastExportFolder = folder;
      const setup = (raw as { recordingSetup?: unknown }).recordingSetup;
      if (setup !== undefined) recordingSetup = readRecordingSetup(setup);
    } catch { /* first run: defaults */ }
  }
  lang = resolveLang(settings.language, systemLocales());
}

export async function updateSettings(patch: Partial<AppSettings>): Promise<SettingsInfo> {
  settings = { ...settings, ...patch };
  lang = resolveLang(settings.language, systemLocales());
  await persist();
  const info = settingsInfo();
  for (const l of listeners) l(info);
  return info;
}

/** The write in progress; the next one waits for it. */
let writing: Promise<void> = Promise.resolve();

async function persist(): Promise<void> {
  if (ephemeral) return;
  // One write at a time, each with the settings as they are when its turn comes: choices made in
  // quick succession (the recording setup saves each one) can never leave an older file behind.
  const next = writing.then(() => writeFileAtomic(file(), JSON.stringify({
    ...settings, ...(lastExportFolder ? { lastExportFolder } : {}), ...(recordingSetup ? { recordingSetup } : {}),
  }, null, 2)));
  writing = next.catch(() => undefined);
  await next;
}

export function getLastExportFolder(): string | null {
  return lastExportFolder;
}

/** Remembers where the user saved an export (kept in memory only during test runs). */
export async function setLastExportFolder(dir: string): Promise<void> {
  if (!isAbsolute(dir) || dir === lastExportFolder) return;
  lastExportFolder = dir;
  await persist();
}

/** The choices the recording setup screen starts from: the last ones made there, or the defaults. */
export function getRecordingSetup(): RecordingSetup {
  return recordingSetup ?? { ...DEFAULT_RECORDING_SETUP };
}

/** Keeps the setup screen's choices for the next recording (in memory only during test runs). */
export async function setRecordingSetup(setup: RecordingSetup): Promise<void> {
  if (recordingSetup && JSON.stringify(recordingSetup) === JSON.stringify(setup)) return;
  recordingSetup = { ...setup };
  await persist();
}

export function onSettingsChanged(fn: (info: SettingsInfo) => void): void {
  listeners.add(fn);
}

/** Translates a main-process string into the current language. */
export function tm(text: string, params?: Params): string {
  return translate(lang, text, params);
}

export function currentLang(): Lang {
  return lang;
}
