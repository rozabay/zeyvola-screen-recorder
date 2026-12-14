# Contributing to Zeyvola

Thanks for taking the time to help. Bug reports and suggestions are welcome as [Issues](https://github.com/YildizDikme/zeyvola-screen-recorder/issues).

**Code contributions (pull requests) are not accepted for now**, as the README says. The build and pull request notes below describe how changes are made and checked in this repository; they are useful if you want to reproduce a bug from source.

## Reporting a bug
Search the existing Issues first. If the bug is new, open an Issue with the **Hata bildirimi / Bug report** template and include:

- **Zeyvola version**: shown in Zeyvola under **Settings › About**.
- **Operating system and computer**: for example "macOS 15.x, MacBook Air M2" or "Windows 11, x64". On Windows, say if your edition ends in **N** (for example "Windows 11 Pro N"). The template's field asks for macOS; Windows users can write their Windows version there.
- **What happened** and what you expected instead.
- **Steps to reproduce**, numbered, starting from opening Zeyvola.
- **Context**: what you were recording (full screen, window or region; camera, microphone, system audio) or, for export problems, the export settings (MP4 or WebM, 1080p or 4K, 30 or 60 fps).
- **Error messages and screenshots**, if any.
- **Log file**, if it helps: builds newer than 0.1.0 have **Open log folder** under **Settings › Storage and privacy**. The log records crashes and interrupted recordings, stays on your computer and is never sent anywhere; attach it only if you want to.

Before you attach screenshots or videos of your recordings, hide any personal information in them.

Testing the Windows version on a real PC? The step-by-step checklist in [docs/windows-deneme-listesi.md](docs/windows-deneme-listesi.md) (Turkish, button names in both languages) lists what to note and send.

## Security problems
Please do **not** open a public Issue for a vulnerability. Use the repository's **Security** tab › **Report a vulnerability**, as described in [SECURITY.md](SECURITY.md).

## Suggesting a feature
Open an Issue that describes:
- the problem you are trying to solve or the video you are trying to make;
- what you would expect Zeyvola to do;
- which platform it concerns (macOS, Windows or both).

Zeyvola is built to work entirely on your computer: it makes no network requests and sends no telemetry. Suggestions are weighed with that in mind.

## Building from source
Requirements (from the README): macOS on Apple silicon; Node.js 22.12 or later (`.nvmrc`); pnpm 10 (`packageManager` in `package.json`); Xcode Command Line Tools (`xcode-select --install`).

```bash
nvm use                       # Node version from .nvmrc
pnpm install
pnpm --filter @zeyvola/desktop exec node node_modules/electron/install.js   # Electron binary
pnpm dev                      # build and open the app (pnpm build && pnpm start)
pnpm typecheck                # type check
pnpm test                     # module boundary check and unit tests (Vitest)
pnpm package                  # local macOS package -> apps/desktop/out/mp4/darwin-<arch>/
```

In-app test suites start the real app with a temporary projects folder and synthetic camera and microphone, so your own projects are never read. They need a display and a GPU:
- `pnpm smoke`: self-test of the rendering, privacy effects, encoders and file writers.
- `pnpm uitest`: drives the main flow through the interface.
- `pnpm perftest`: times automatic zoom, playback and export.

There is no separate lint or format command; `pnpm typecheck` and `pnpm test` are what CI runs. More detail, including the native helpers and the real-capture tests, is in the README under *Building from source*.

## Pull requests
Pull requests are not accepted for now. If that changes, this is what a change is expected to meet:

- **Small and focused.** One fix or feature per pull request, with a short description of what changed and why.
- **Tests.** Add or update Vitest tests (`*.test.ts` next to the code) for logic changes.
- **Checks.** `pnpm typecheck` and `pnpm test` pass. For recording, rendering, export or interface changes, also run `pnpm smoke` (and `pnpm uitest` where relevant) and say on which OS you tested.
- **Interface text.** New text is written in Turkish in `t("...")` and gets its English translation in `apps/desktop/src/shared/i18n-en.ts`; the tests check this.
- **Generated files.** Do not edit `docs/THIRD_PARTY_NOTICES.md`, `docs/licenses/inventory.md` or `docs/screenshots/` by hand; they are produced by the tools in `tools/` and `pnpm docshots`.
- **Dependencies.** Follow "Yeni bağımlılık eklerken" in [docs/licenses/README.md](docs/licenses/README.md); shipped components are limited to a small set of permissive licenses.
- **Privacy.** No network requests, telemetry or keystroke recording.

## License
Zeyvola's source code is published under the [PolyForm Shield License 1.0.0](LICENSE). It is a source-available license, not an open-source license in the OSI sense; the required notice lines are in [NOTICE](NOTICE). The README's *License* section has a short summary, but the license text governs. The license text has no separate section on contributions; see [LICENSE](LICENSE).

The "Zeyvola" name and logo are covered in [TRADEMARKS.md](TRADEMARKS.md); the license grants no trademark rights.

---

## Türkçe özet
- **Hata bildirimi:** [Issues](https://github.com/YildizDikme/zeyvola-screen-recorder/issues) üzerinden **Hata bildirimi / Bug report** şablonuyla. Zeyvola sürümünü (**Ayarlar › Hakkında**), işletim sistemini ve bilgisayarı, ne olduğunu, yeniden üretme adımlarını ve dışa aktarma ayarlarını yazın. Ekran görüntülerindeki kişisel bilgileri gizleyin.
- **Öneri:** Çözmek istediğiniz sorunu ve beklediğiniz davranışı bir Issue olarak yazın.
- **Güvenlik açıkları:** Herkese açık Issue açmayın; [SECURITY.md](SECURITY.md) dosyasındaki özel bildirim yolunu kullanın.
- **Kod katkısı:** Şimdilik dışarıdan pull request kabul edilmiyor.
- **Kaynaktan derleme:** Yukarıdaki komutlar; ayrıntılar README'deki *Kaynaktan derleme* bölümünde.
- **Lisans:** [PolyForm Shield License 1.0.0](LICENSE), kaynağı açık (source-available) bir lisans; OSI anlamında açık kaynak değildir. Ad ve logo için [TRADEMARKS.md](TRADEMARKS.md).
