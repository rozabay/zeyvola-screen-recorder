export const DEPENDS: string[];
export const SUGGESTS: string[];
export const REQUIRED_FILES: string[];
export interface ListingEntry { mode: string; owner: string; size: number; path: string; link: string | null }
export function maintainerOf(...candidates: unknown[]): string | null;
export function debArch(arch: string): 'amd64' | 'arm64';
export function debControl(o: { version: string; arch: string; maintainer: string; installedKb: number; homepage: string }): string;
export function desktopEntry(): string;
export function parseListing(text: string): ListingEntry[];
export function debProblems(deb: { fields: Record<string, string>; listing: ListingEntry[] }): string[];
export function readDeb(file: string): { fields: Record<string, string>; listing: ListingEntry[] };
