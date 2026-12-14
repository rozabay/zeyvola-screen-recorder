/**
 * Stand-in for the `electron` module in unit tests (vitest.config.ts aliases `electron` to this file).
 *
 * The real package's entry point is not a library: it returns the path of the Electron binary and,
 * when the binary is missing, downloads it right there (Electron 44's npm package has no install
 * script). On a fresh install several test workers imported it at once, each starting that download
 * into the same folder, while licenses.test.ts read the binary's license files: the first `pnpm test`
 * failed and the next one passed. Unit tests never need the real module.
 *
 * Tests that exercise Electron behaviour replace it with `vi.mock('electron', () => …)`. Anything else
 * that reaches for an Electron API fails with a message that says so, instead of silently returning
 * undefined.
 */
function unavailable(name: string): Record<string, never> {
  return new Proxy({} as Record<string, never>, {
    get(_target, prop) {
      // Module interop and promise checks probe these; they are not real uses.
      if (typeof prop === 'symbol' || prop === 'then' || prop === '__esModule') return undefined;
      throw new Error(`electron.${name}.${String(prop)} is not available in unit tests; mock it with vi.mock('electron', …)`);
    },
  });
}

export const app = unavailable('app');
export const BrowserWindow = unavailable('BrowserWindow');
export const contextBridge = unavailable('contextBridge');
export const desktopCapturer = unavailable('desktopCapturer');
export const dialog = unavailable('dialog');
export const globalShortcut = unavailable('globalShortcut');
export const ipcMain = unavailable('ipcMain');
export const ipcRenderer = unavailable('ipcRenderer');
export const Menu = unavailable('Menu');
export const nativeImage = unavailable('nativeImage');
export const powerMonitor = unavailable('powerMonitor');
export const powerSaveBlocker = unavailable('powerSaveBlocker');
export const protocol = unavailable('protocol');
export const screen = unavailable('screen');
export const shell = unavailable('shell');
export const systemPreferences = unavailable('systemPreferences');
export const Tray = unavailable('Tray');

export default {
  app, BrowserWindow, contextBridge, desktopCapturer, dialog, globalShortcut, ipcMain, ipcRenderer, Menu, nativeImage,
  powerMonitor, powerSaveBlocker, protocol, screen, shell, systemPreferences, Tray,
};
