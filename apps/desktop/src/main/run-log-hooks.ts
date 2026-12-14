// Where the run log (run-log.ts) hears about trouble in the main process: errors, crashed
// windows and helper processes, frozen windows, the exit, and a start that failed.
import type { EventEmitter } from 'node:events';
import { describeError, type RunLog } from './run-log';
import { tm } from './settings';

type Log = Pick<RunLog, 'write' | 'end'>;

/** The parts of Electron's `app` that are watched (an EventEmitter in tests). */
export type WatchedApp = Pick<EventEmitter, 'on'>;

export interface RunLogWatch {
  /** `process`, or a stand-in. */
  proc: Pick<NodeJS.Process, 'on'>;
  app: WatchedApp;
  /** Which of our windows a page belongs to: main, hud, … */
  windowName: (wc: unknown) => string;
  stderr?: (text: string) => void;
}

export function watchRunLog(runLog: Log, { proc, app, windowName, stderr = (t) => process.stderr.write(t) }: RunLogWatch): void {
  // app.quit() and app.exit() (relaunches included) both end here; a crash or a kill does not.
  proc.on('exit', (code: number) => runLog.end(code));
  // The monitor only watches: Electron still shows its error dialog as before.
  proc.on('uncaughtExceptionMonitor', (e: Error, origin: string) => runLog.write('main-exception', { origin, ...describeError(e) }));
  // Electron only warns about these; listening hides that warning, so it is printed here instead.
  proc.on('unhandledRejection', (reason: unknown) => {
    runLog.write('main-unhandled-rejection', describeError(reason));
    stderr(`Yakalanmamış promise hatası: ${String(reason)}\n`);
  });
  app.on('render-process-gone', (_e: unknown, wc: unknown, d: { reason: string; exitCode: number }) => {
    if (d.reason !== 'clean-exit') runLog.write('window-process-gone', { window: windowName(wc), reason: d.reason, exitCode: d.exitCode });
  });
  app.on('child-process-gone', (_e: unknown, d: { type: string; reason: string; exitCode: number; name?: string; serviceName?: string }) => {
    if (d.reason !== 'clean-exit') runLog.write('child-process-gone', { type: d.type, reason: d.reason, exitCode: d.exitCode, name: d.name, serviceName: d.serviceName });
  });
  app.on('browser-window-created', (_e: unknown, win: Pick<EventEmitter, 'on'> & { webContents: unknown }) => {
    const wc = win.webContents;
    win.on('unresponsive', () => runLog.write('window-unresponsive', { window: windowName(wc) }));
    win.on('responsive', () => runLog.write('window-responsive', { window: windowName(wc) }));
  });
}

export interface StartupFailure {
  showErrorBox: (title: string, content: string) => void;
  exit: (code: number) => void;
  runLog: Pick<RunLog, 'write' | 'dir'> | null;
  stderr?: (text: string) => void;
}

/**
 * The app could not start (the projects folder cannot be made, settings cannot be read, …).
 * Says so in a native dialog before quitting: without it the app opens and closes at once,
 * with nothing on screen to say why.
 */
export function reportStartupFailure(e: unknown, { showErrorBox, exit, runLog, stderr = (t) => process.stderr.write(t) }: StartupFailure): void {
  stderr(`Başlatma hatası: ${String(e)}\n`);
  runLog?.write('startup-failed', describeError(e));
  const detail = e instanceof Error ? e.message : String(e);
  try {
    showErrorBox(tm("Zeyvola açılamadı"), runLog
      ? tm("Başlatılırken bir hata oluştu:\n{detail}\n\nAyrıntılar şu klasördeki günlükte: {dir}", { detail, dir: runLog.dir })
      : tm("Başlatılırken bir hata oluştu:\n{detail}", { detail }));
  } catch { /* no dialog possible: the message is on stderr and in the log */ }
  exit(1);
}
