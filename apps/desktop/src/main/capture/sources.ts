import { waylandSession } from './session-type';

/**
 * Which screen or window a recording uses. Pure functions (no Electron import), so the rules are
 * unit-tested with the source ids of every platform on any machine.
 *
 * The one rule: a recording records exactly the source the person picked, or nothing. If the picked
 * window was closed or the display unplugged, the recording stops with "Seçilen kaynak artık mevcut
 * değil." It never falls back to another window with the same name, "any screen", or the first source.
 */

/** The fields of Electron's DesktopCapturerSource these rules read. */
export interface SourceLike {
  id: string;
  name: string;
  display_id: string;
}

export interface PickedTarget {
  kind: 'display' | 'window' | 'region';
  sourceId: string;
  displayId?: string;
}

/**
 * The same check as session-type.ts (XDG_SESSION_TYPE, and WAYLAND_DISPLAY when the type is unset).
 * In a Wayland session screens and windows can only be shared through the desktop portal
 * (xdg-desktop-portal) and PipeWire; the X11 capturer serves an X11 session, XWayland included.
 */
export function isWaylandSession(env: Record<string, string | undefined> = process.env): boolean {
  return waylandSession('linux', env);
}

/**
 * The source types to ask desktopCapturer for.
 *
 * Linux under Wayland: screens only. There the list is the portal's own dialog (Chromium's
 * "delegated source list"): the person picks one source in it and the list holds just that one.
 * Asked for screens and windows together, Electron 44 opens one dialog for both and reports the
 * choice as a window whatever it was, so the app could not tell a screen from a window, and a window
 * cannot be followed on Wayland (no global pointer or window position for apps). Window recording
 * therefore needs an X11 session on Linux.
 */
export function sourceTypesFor(platform: NodeJS.Platform = process.platform, env: Record<string, string | undefined> = process.env): ('screen' | 'window')[] {
  return platform === 'linux' && isWaylandSession(env) ? ['screen'] : ['screen', 'window'];
}

/**
 * How to ask desktopCapturer for the list the recording screen shows: groups of types, asked one
 * group after the other. Linux under X11: screens, then windows. Asked together, Chromium runs its
 * X11 screen and window capturers at the same time, and the screen capturer can fail to start
 * ("Failed to initialize pixel buffer"), leaving no screen in the list.
 */
export function listingGroups(platform: NodeJS.Platform = process.platform, env: Record<string, string | undefined> = process.env): ('screen' | 'window')[][] {
  const types = sourceTypesFor(platform, env);
  return platform === 'linux' ? types.map((t) => [t]) : [types];
}

/** The types to look the picked source up again with when recording starts: only its own kind. */
export function lookupTypes(kind: PickedTarget['kind'], platform: NodeJS.Platform = process.platform, env: Record<string, string | undefined> = process.env): ('screen' | 'window')[] {
  const want = kind === 'window' ? 'window' : 'screen';
  return sourceTypesFor(platform, env).filter((t) => t === want);
}

/**
 * A source chosen in the desktop portal's dialog (Linux, Wayland): Chromium marks such ids with
 * ":s" (DesktopMediaID::IdType::kNativePickerSession), e.g. "screen:3:0:s". The number counts
 * portal sessions, not screens: it means nothing outside this run of the app.
 */
export function isPortalSourceId(id: string, platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'linux' && /^(screen|window):\d+:\d+:s$/.test(id);
}

/**
 * The picked source in a fresh list, or undefined.
 *
 * - The id must be the same. Ids are stable while their screen or window exists (macOS display and
 *   window numbers, Windows window handles and screen indexes, X11 monitor atoms and window ids).
 * - The kind must fit: a window target never records a screen, a screen or region never a window.
 * - A screen id can be an index (Windows), so after a display is unplugged the same id may name
 *   another display: when both sides know the display, it must still be the one picked.
 * - Nothing else is matched: not the name (two windows can both be "Terminal"), not "any screen",
 *   not the first source, and not a portal id with another session number (see isPortalSourceId:
 *   such a source is reused as it is, never looked up again).
 */
export function findMatchingSource<S extends SourceLike>(sources: readonly S[], target: PickedTarget): S | undefined {
  const src = sources.find((s) => s.id === target.sourceId);
  if (!src) return undefined;
  const isScreen = src.id.startsWith('screen:');
  if (isScreen !== (target.kind === 'display' || target.kind === 'region')) return undefined;
  if (isScreen && target.displayId && src.display_id && src.display_id !== target.displayId) return undefined;
  return src;
}
