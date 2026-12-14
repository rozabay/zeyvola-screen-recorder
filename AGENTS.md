# AGENTS.md

Working brief for coding agents in this repository. `README.md` is the user-facing documentation; `CONTRIBUTING.md` is for people.

## Project
Zeyvola is an Electron + TypeScript + React desktop app that records screen, camera, microphone and system audio as separate tracks, then edits them (automatic zoom from clicks, privacy masks, camera layout, 16:9/9:16/1:1/4:5) and exports MP4 or WebM. Targets macOS 13+ (Apple silicon, Intel) and Windows 10/11 x64; Linux x64 is a preview (`.deb` for Debian/Ubuntu, X11 and Wayland): built from source, not published; tried on X11, Ubuntu 24.04 x64 in CI only. pnpm workspace; source-available under PolyForm Shield 1.0.0.

## Repository layout
- `apps/desktop` (`@zeyvola/desktop`): the Electron app. `src/main` main process (capture, projects, export writers, settings), `src/preload` (IPC channel allowlist exposed as `window.zeyvola`), `src/renderer` (React UI, editor, in-app test suites in `testing/`), `src/shared` (code used by both: i18n, brand, distribution profiles), `scripts/` (build, start, package, run-suite, release assets).
- `packages/timing`: integer tick time base (1 s = 705,600,000 ticks).
- `packages/project-model`: document schema, commands, undo/redo, `evaluate()`, persistence.
- `packages/zoom-engine`: automatic zoom suggestions.
- `packages/compositor`: WebGL2 renderer for preview and export.
- `packages/media-web`: MP4 and WebM writers.
- `packages/protocol`: IPC contract as zod schemas.
- `native/recorder-macos`: Swift recording helper (ScreenCaptureKit).
- `native/input-macos`: Swift click and scroll helper.
- `native/audio-macos`: Swift helper that decodes imported audio and rewrites it as Opus.
- `native/helper-windows`: C helper for Windows (clicks, imported audio, Media Foundation MP4), cross-compiled with Zig.
- `tests/`: suites outside `pnpm test`: `audit/` (privacy harness, persistence audit), `real-capture/` and `real-capture-web/` (real screen recording; `linux-pointer.py` for Linux CI), `media-check/` (file checks with AVFoundation / Media Foundation), `windows-env/` and `windows-terms/` (Windows CI helpers).
- `tools/`: module boundary check, license inventory and third-party notices, codec audit, FFmpeg source package, Electron artifact download, Zig fetch, Windows test script.
- `docs/`: generated license notices and records, README images and screenshots, Windows test checklist (Turkish).
- `.github/workflows`: `ci.yml` (macOS: install, typecheck, test), `windows.yml` (Windows runner; only on `ci/windows**` branches or started by hand), `linux.yml` (Ubuntu runner on Xvfb: typecheck, test, `.deb` build and lintian, install, smoke and interface tests with a real X11 recording; on pull requests, `main` and `ci/linux**`).

## Setup and commands
Node >= 22.12 (`.nvmrc`: 22.21.1), pnpm 10 (`packageManager: pnpm@10.15.0`; `corepack enable` provides it). The documented setup is macOS (Apple silicon) with Xcode Command Line Tools; packaging, native helpers and audits call `swiftc`, `clang`, `codesign` and similar tools.

```bash
nvm use
pnpm install
pnpm --filter @zeyvola/desktop exec node node_modules/electron/install.js   # Electron binary (needed by dev, smoke and licenses.test.ts)
pnpm dev          # pnpm build, then pnpm start
pnpm build        # main (esbuild), renderer (vite) and license files into apps/desktop/dist
pnpm start        # run the built app; on macOS through an ad hoc signed dev bundle in apps/desktop/.dev-app
pnpm typecheck    # tsc -p tsconfig.json --noEmit
pnpm test         # node tools/check-boundaries.mjs && vitest run
pnpm package      # local package -> apps/desktop/out/<profile>/<platform>-<arch>/
```

- Package options: `pnpm package -- --profile mp4|webm [--platform darwin|win32|linux] [--arch arm64|x64]`; then `pnpm codec-audit -- apps/desktop/out/mp4/darwin-arm64 --profile mp4 --probe --release`. On Linux, `pnpm package:deb` builds the `.deb` (maintainer from the `maintainer` field in `apps/desktop/package.json`).
- In-app suites (start the real app; need a display and a GPU; not run in CI on macOS): `pnpm smoke`, `pnpm perftest`, `pnpm uitest`, `pnpm docshots`.
- Native helpers: `pnpm native:mac`, `pnpm native:input`, `pnpm native:audio` (macOS); `pnpm native:win` (needs Zig at `tools/.cache/zig/zig` or `$ZIG`).
- Audit tests: `npx vitest run --config tests/audit/vitest.audit.config.ts` and `node tests/audit/run-privacy-harness.mjs`.
- There is no lint or format script, and no ESLint or Prettier config. `pnpm typecheck` and `pnpm test` are the gates.
- `ZEYVOLA_DIST` selects the build profile: `mp4` (default, published), `webm`, `webm-vp8` (see `apps/desktop/src/shared/distribution.ts`).

## Code conventions
- TypeScript in strict mode with `noUncheckedIndexedAccess` and `verbatimModuleSyntax` (type-only imports use `import type`). ESM, `moduleResolution: bundler`; imports between TypeScript files have no file extension. React 19 function components in `.tsx`.
- No formatter is configured; match the surrounding code: 2-space indentation, single quotes, semicolons. File names are kebab-case (`helper-client.ts`); screen components under `renderer/screens` are PascalCase (`Editor.tsx`).
- Tests: Vitest. `*.test.ts` files sit next to the code they test; only `packages/*/src/**` and `apps/desktop/src/**` are collected. Fixtures live in `__fixtures__/`.
- Module boundaries, enforced by `tools/check-boundaries.mjs` in `pnpm test`: `timing`, `project-model` and `zoom-engine` must not import Electron or Node built-ins and must not use the DOM; `compositor`, `media-web` and `protocol` must not import Electron or Node built-ins.
- Time in the model is integer ticks from `@zeyvola/timing`, not float seconds.
- New renderer-to-main IPC: add the channel to the allowlist in `apps/desktop/src/preload/preload.ts` and validate its payload with a schema in `packages/protocol`.
- UI text: the Turkish string is the key in `t("...")` / `tm("...")`. Add the English text for every new string to `apps/desktop/src/shared/i18n-en.ts` with the same `{placeholders}`; `i18n.test.ts` fails otherwise.
- Shortcut labels go through `apps/desktop/src/shared/shortcut-label.ts` (symbols on macOS, Ctrl/Alt/Shift on Windows).
- Code comments and Vitest test names are mostly English; tool output, error strings and in-app test step names are mostly Turkish. Recent commit messages are one-line Turkish summaries.

## Do not
- Hand-edit generated files: `docs/THIRD_PARTY_NOTICES.md` (`node tools/third-party-notices.mjs --write`), `docs/licenses/inventory.md` and `docs/licenses/platform-packages.json` (`pnpm licenses`), `docs/licenses/ffmpeg-source.json` (`node tools/ffmpeg-source.mjs`), `docs/screenshots/*` (`pnpm docshots`), `pnpm-lock.yaml` (pnpm).
- Run `pnpm licenses` or `pnpm docshots` unless the task needs it: both rewrite tracked files.
- Commit build output (`apps/desktop/dist`, `apps/desktop/out`, `apps/desktop/.dev-app`, `native/*/bin`, `native/*/.build`; all git-ignored) or signing material (`.env*`, `*.p12`, `*.key` and the like).
- Change `LICENSE`, `NOTICE`, `TRADEMARKS.md`, or the author, license and copyright fields. `brand.test.ts` checks that `apps/desktop/src/shared/brand.ts`, `apps/desktop/package.json`, `NOTICE`, `README.md` and `TRADEMARKS.md` agree. The code is source-available (PolyForm Shield 1.0.0), not OSI open source; do not describe it otherwise.
- Add a dependency without following "Yeni bağımlılık eklerken" in `docs/licenses/README.md`. Shipped packages must be MIT, ISC, BSD-2/3-Clause, Apache-2.0, Zlib or 0BSD, and `licenses.test.ts` pins the shipped set (react, react-dom, scheduler, zod).
- Add an H.264 or AAC encoder to the app or use Electron's OpenH264 software encoder. H.264 and AAC come only from the operating system's encoders (VideoToolbox / AudioToolbox, Media Foundation). `run-suite.mjs` fails if OpenH264 appears in the app log; `tools/codec-audit.mjs` checks packages. Codec patent questions must never be marked as resolved (`licenses.test.ts`).
- Add network requests or telemetry to the app, record keystrokes, or let the click helpers read anything beyond mouse buttons and scrolling (see `SECURITY.md`, Scope). Every exported frame must still pass through the privacy masks.
- Read or write the user's real projects (`~/Movies/Zeyvola Projeleri`) in tests; the in-app suites use a temporary folder.
- Use the Zeyvola name or logo for modified builds (`TRADEMARKS.md`).

## Verify a change
1. `pnpm typecheck`
2. `pnpm test` (CI runs exactly these two on macOS after `pnpm install --frozen-lockfile` and the Electron binary install).
3. Dependencies changed: `node tools/license-inventory.mjs`, `node tools/third-party-notices.mjs --write`, review the diff, then `node tools/third-party-notices.mjs --check`.
4. Recording, rendering, export or UI changed: `pnpm smoke`, and `pnpm uitest` where relevant, on a machine with a display and a GPU.
5. Persistence or privacy masks changed: the two audit commands above.
6. Packaging or codecs changed: `pnpm package`, then `pnpm codec-audit` on the output as shown above.
7. Windows-specific code: push to a `ci/windows*` branch or start the Windows workflow by hand. Linux-specific code: `linux.yml` runs on the pull request.
8. `git status`: no generated or build files you did not mean to change.

Note: the README says code contributions (pull requests) are not accepted for now. Bug reports and suggestions go to Issues; security reports follow `SECURITY.md`.
