import type { RecordingSetup, SourceInfo } from '@zeyvola/protocol';

/**
 * Choices of the recording setup screen (screens/NewRecording.tsx) that do not need the screen:
 * what is preselected when it opens, and whether "Kaydı başlat" can start yet.
 */

export type SetupKind = RecordingSetup['kind'];

/**
 * The first setup, used only if the app's settings cannot be read. Main normally answers with these
 * (DEFAULT_RECORDING_SETUP in packages/protocol, which the renderer does not import: it would bring
 * zod into the page). recording-setup.test.ts keeps the two equal.
 */
export const FIRST_SETUP: RecordingSetup = {
  kind: 'display', displayId: null,
  cameraOn: true, cameraId: null, cameraLabel: null,
  micOn: true, micId: null, micLabel: null,
  systemAudio: true, fps: 60, quality: 'high', countdown: 3,
};

/** The sources a kind of recording picks from: windows for a window, displays otherwise. */
export function sourcesFor(kind: SetupKind, sources: readonly SourceInfo[]): SourceInfo[] {
  return sources.filter((s) => (kind === 'window' ? s.kind === 'window' : s.kind === 'display'));
}

/**
 * What is selected when the setup opens or the kind changes. A display or region recording starts
 * on the display picked last time while it is connected, else on the first one (the main display).
 * A window is never picked for the user: the first window in the list is rarely the one meant, and
 * a quick "Kaydı başlat" then recorded it (usage test, 2026-12-10).
 */
export function initialSource(kind: SetupKind, visible: readonly SourceInfo[], displayId: string | null): string | null {
  if (kind === 'window') return null;
  return (displayId !== null ? visible.find((s) => s.displayId === displayId) : undefined)?.id ?? visible[0]?.id ?? null;
}

/**
 * The camera or microphone to use: the one saved last time, found by its id or else by its name
 * (ids change with the browser data); when it is not connected, the first one (the system's default).
 * '' while there is none.
 */
export function pickDevice(devices: readonly { deviceId: string; label: string }[], savedId: string | null, savedLabel: string | null): string {
  const found = (savedId ? devices.find((d) => d.deviceId === savedId) : undefined)
    ?? (savedLabel ? devices.find((d) => d.label === savedLabel) : undefined)
    ?? devices[0];
  return found?.deviceId ?? '';
}

/** What still has to be chosen before the recording can start, or null when nothing. */
export function missingChoice(kind: SetupKind, sourceSelected: boolean, regionSelected: boolean): 'window' | 'source' | 'region' | null {
  if (!sourceSelected) return kind === 'window' ? 'window' : 'source';
  if (kind === 'region' && !regionSelected) return 'region';
  return null;
}
