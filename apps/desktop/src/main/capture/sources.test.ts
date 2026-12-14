import { describe, expect, it } from 'vitest';
import { findMatchingSource, isPortalSourceId, isWaylandSession, listingGroups, lookupTypes, sourceTypesFor, type PickedTarget, type SourceLike } from './sources';

const src = (id: string, name: string, display_id = ''): SourceLike => ({ id, name, display_id });
const pick = (kind: PickedTarget['kind'], sourceId: string, displayId?: string): PickedTarget => ({ kind, sourceId, ...(displayId ? { displayId } : {}) });

describe('findMatchingSource: the picked source or nothing', () => {
  it('finds the same id', () => {
    const list = [src('screen:0:0', 'Ekran 1', '1'), src('screen:1:0', 'Ekran 2', '2'), src('window:4242:0', 'Notlar')];
    expect(findMatchingSource(list, pick('display', 'screen:1:0', '2'))?.name).toBe('Ekran 2');
    expect(findMatchingSource(list, pick('region', 'screen:0:0', '1'))?.name).toBe('Ekran 1');
    expect(findMatchingSource(list, pick('window', 'window:4242:0'))?.name).toBe('Notlar');
  });

  it('Windows: never records another window when the picked one is gone', () => {
    // Window handles; every window id ends in ":0" there, so a pattern on the id would join them.
    const list = [src('screen:0:0', 'Screen 1', '2528732444'), src('window:99812:0', 'Terminal'), src('window:5511:0', 'Belgeler')];
    expect(findMatchingSource(list, pick('window', 'window:132644:0'))).toBeUndefined();
    // Not even a window with the same title, nor the screen, nor the first source.
    expect(findMatchingSource([src('window:99812:0', 'Terminal')], pick('window', 'window:132644:0'))).toBeUndefined();
  });

  it('Windows: a screen index that now names another display is refused', () => {
    // "screen:1:0" was the second monitor (display 2779098405); after unplugging another monitor
    // the index names a different display.
    const after = [src('screen:0:0', 'Screen 1', '2528732444'), src('screen:1:0', 'Screen 2', '1112223334')];
    expect(findMatchingSource(after, pick('display', 'screen:1:0', '2779098405'))).toBeUndefined();
    expect(findMatchingSource(after, pick('region', 'screen:1:0', '2779098405'))).toBeUndefined();
    // Still the same display: fine.
    const same = [src('screen:0:0', 'Screen 1', '2528732444'), src('screen:1:0', 'Screen 2', '2779098405')];
    expect(findMatchingSource(same, pick('display', 'screen:1:0', '2779098405'))?.name).toBe('Screen 2');
  });

  it('macOS: an unplugged display or a closed window gives nothing, whatever else is listed', () => {
    const list = [src('screen:1:0', 'Built-in Retina Display', '1'), src('window:8812:0', 'Notlar'), src('window:8813:0', 'Notlar')];
    expect(findMatchingSource(list, pick('display', 'screen:69733382:0', '69733382'))).toBeUndefined();
    expect(findMatchingSource(list, pick('window', 'window:8800:0'))).toBeUndefined();
  });

  it('Linux X11: ids are exact too (monitor atoms and X window ids)', () => {
    const list = [src('screen:519:0', 'Screen 1', '28851242'), src('window:62914563:0', 'Terminal'), src('window:62914570:0', 'Terminal')];
    expect(findMatchingSource(list, pick('window', 'window:62914570:0'))?.id).toBe('window:62914570:0');
    expect(findMatchingSource(list, pick('window', 'window:62914599:0'))).toBeUndefined();
  });

  it('never matches by name, kind or position', () => {
    const list = [src('screen:0:0', 'Ekran'), src('window:1:0', 'Ekran')];
    expect(findMatchingSource(list, pick('display', 'screen:7:0'))).toBeUndefined();
    expect(findMatchingSource(list, pick('window', 'window:7:0'))).toBeUndefined();
    expect(findMatchingSource([], pick('display', 'screen:0:0'))).toBeUndefined();
  });

  it('never gives a screen to a window target or a window to a screen target', () => {
    const list = [src('screen:5:0', 'Ekran'), src('window:5:0', 'Pencere')];
    expect(findMatchingSource([src('screen:5:0', 'Ekran')], pick('window', 'screen:5:0'))).toBeUndefined();
    expect(findMatchingSource([src('window:5:0', 'Pencere')], pick('display', 'window:5:0'))).toBeUndefined();
    expect(findMatchingSource(list, pick('region', 'window:5:0'))).toBeUndefined();
  });

  it('does not join portal sessions by their number: a portal id is reused as it is, not looked up', () => {
    // A new list from the portal is a new choice in a new dialog; its number says nothing about the old one.
    expect(findMatchingSource([src('screen:2:0:s', 'Ekran')], pick('display', 'screen:1:0:s'))).toBeUndefined();
    expect(findMatchingSource([src('window:4:0:s', 'Terminal')], pick('window', 'window:1:0:s'))).toBeUndefined();
  });
});

describe('Linux capture sources', () => {
  it('recognises a Wayland session (XDG_SESSION_TYPE, or WAYLAND_DISPLAY when the type is unset)', () => {
    expect(isWaylandSession({ XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' })).toBe(true);
    expect(isWaylandSession({ XDG_SESSION_TYPE: ' Wayland ' })).toBe(true);
    expect(isWaylandSession({ WAYLAND_DISPLAY: 'wayland-0' })).toBe(true);
    expect(isWaylandSession({ XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: 'wayland-0' })).toBe(false);
    expect(isWaylandSession({ DISPLAY: ':99' })).toBe(false);
  });

  it('asks for screens and windows everywhere except a Wayland session on Linux', () => {
    expect(sourceTypesFor('darwin', { XDG_SESSION_TYPE: 'wayland' })).toEqual(['screen', 'window']);
    expect(sourceTypesFor('win32', {})).toEqual(['screen', 'window']);
    expect(sourceTypesFor('linux', { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' })).toEqual(['screen', 'window']);
    expect(sourceTypesFor('linux', { DISPLAY: ':99' })).toEqual(['screen', 'window']);
    expect(sourceTypesFor('linux', { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' })).toEqual(['screen']);
    expect(sourceTypesFor('linux', { WAYLAND_DISPLAY: 'wayland-0' })).toEqual(['screen']);
  });

  it('lists screens and windows one after the other on Linux, together elsewhere', () => {
    expect(listingGroups('linux', { DISPLAY: ':99' })).toEqual([['screen'], ['window']]);
    expect(listingGroups('linux', { XDG_SESSION_TYPE: 'wayland' })).toEqual([['screen']]);
    expect(listingGroups('darwin', {})).toEqual([['screen', 'window']]);
    expect(listingGroups('win32', {})).toEqual([['screen', 'window']]);
  });

  it('looks the picked source up again among its own kind only', () => {
    expect(lookupTypes('display', 'win32', {})).toEqual(['screen']);
    expect(lookupTypes('region', 'darwin', {})).toEqual(['screen']);
    expect(lookupTypes('window', 'linux', { DISPLAY: ':0' })).toEqual(['window']);
    // Wayland: no windows, so a window target finds nothing (and the recording does not start).
    expect(lookupTypes('window', 'linux', { XDG_SESSION_TYPE: 'wayland' })).toEqual([]);
  });

  it('treats only Linux ids with the portal mark as portal sources', () => {
    expect(isPortalSourceId('screen:3:0:s', 'linux')).toBe(true);
    expect(isPortalSourceId('window:12:0:s', 'linux')).toBe(true);
    expect(isPortalSourceId('screen:519:0', 'linux')).toBe(false);
    expect(isPortalSourceId('window:62914563:0', 'linux')).toBe(false);
    expect(isPortalSourceId('screen:3:0:s', 'win32')).toBe(false);
    expect(isPortalSourceId('screen:3:0:s', 'darwin')).toBe(false);
    expect(isPortalSourceId('screen:3:0:w', 'linux')).toBe(false);
    expect(isPortalSourceId('screen:x:0:s', 'linux')).toBe(false);
  });
});
