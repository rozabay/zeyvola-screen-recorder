export interface SandboxFacts {
  helper: { uid: number; mode: number } | null;
  sysctl: { unprivilegedUsernsClone?: string; maxUserNamespaces?: string; apparmorRestrictUnprivilegedUserns?: string };
}
export interface SandboxState { ok: boolean; via: 'suid' | 'userns' | null; blockedBy: string[] }
export function sandboxState(facts: SandboxFacts): SandboxState;
export function readSandboxFacts(electronDir: string): SandboxFacts;
export function sandboxAdvice(electronDir: string, state: SandboxState): string[];
export function linuxSandboxArgs(
  electronDir: string,
  opts?: { platform?: string; env?: Record<string, string | undefined>; facts?: SandboxFacts },
): { args: string[]; warning?: string[]; error?: string[] };
