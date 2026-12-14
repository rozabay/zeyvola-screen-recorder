# Değişiklik günlüğü / Changelog

Bu dosya Zeyvola'nın sürümlerindeki önemli değişiklikleri listeler.

*This file lists notable changes in each Zeyvola release.*

## Linux desteği (bu dal) / Linux support (this branch)

Linux (Debian, Ubuntu, Pardus) eklendi: `.deb` paketi, X11 ve Wayland'de yerel kayıt, ayrı izler,
tıklamadan otomatik zoom. macOS ve Windows davranışı değişmedi.

*Linux (Debian, Ubuntu, Pardus) added: a `.deb` package, native recording on X11 and Wayland,
separate tracks, click-driven zoom. macOS and Windows behaviour is unchanged.*

- **Kayıt yardımcısı `zeyvola-kayit`** (GStreamer): ekran **imleç çizilmeden**, kamera, mikrofon ve
  sistem sesi ayrı WebM dosyalarına, tek saatte. X11'de `ximagesrc`, Wayland'de
  `xdg-desktop-portal ScreenCast` + `pipewiresrc`. Çökme sonrası kurtarma macOS'la aynı
  `session.jsonl` biçimini kullanır. *Recording helper (GStreamer): the screen without the pointer,
  camera, microphone and system sound to separate WebM files on one clock. X11 uses `ximagesrc`,
  Wayland the ScreenCast portal. Crash recovery uses the same `session.jsonl` format as macOS.*
- **İmleç yardımcısı `zeyvola-imlec`**: X11'de XInput2 ham olayları, Wayland'de RemoteDesktop
  portalı + libei. Yalnız fare düğmeleri ve kaydırma; klavye hiç okunmaz. *Pointer helper: XInput2
  raw events on X11, the RemoteDesktop portal and libei on Wayland; mouse buttons and scrolling
  only, never the keyboard.*
- **Ses yardımcısı `zeyvola-ses`**: sistem sesi (varsayılan çıkışın monitor kaynağı) ve içe
  aktarılan videonun sesi (AAC → Opus, sistemin GStreamer'ıyla). *Sound helper: system audio and
  imported videos' sound (AAC → Opus through the system's GStreamer).*
- **`.deb` paketi**: `/usr/lib/zeyvola`, `/usr/bin/zeyvola`, masaüstü girdisi ve ikonlar;
  `chrome-sandbox` setuid root, bağımlılıklar GStreamer/PipeWire dahil. *`.deb` package with the
  desktop entry and icons; `chrome-sandbox` setuid root, GStreamer/PipeWire dependencies included.*
- **Kod denetimi**: `tools/codec-audit.mjs` artık ELF ikililerini okur, Linux yardımcılarının
  bağlandığı kitaplıkları listeler ve klavye okuma işaretlerini reddeder. *Codec audit now reads
  ELF binaries, lists the libraries the Linux helpers link and rejects keyboard-reading symbols.*
- **Dışa aktarma**: WebM (VP9 + Opus) her yerde; MP4 yalnız VA-API H.264 kodlayıcısı varsa, yoksa
  uygulama bunu önceden söyleyip WebM yazar. *Export: WebM everywhere; MP4 only where VA-API
  offers an H.264 encoder, otherwise the app says so and writes WebM.*
- **Bilinen sınırlar**: Wayland'de global kısayol ve pencere geometrisi yok (tepsi menüsü, "tüm
  ekran + kırpma"); duraklatma yalnız saati durdurur; `vah264enc` çoğu NVIDIA sisteminde yoktur.
  *Known limits: no global shortcuts or window geometry on Wayland (tray menu, whole screen
  cropped); pausing stops the clock only; `vah264enc` is absent on most NVIDIA systems.*

## 0.2.3 — 2026-12-10

### Yenilikler / New
- Portekizce (Brezilya) arayüz (Pedro Zau). Sistem dili Portekizceyse kendiliğinden seçilir; Ayarlar'dan değiştirilebilir. *Brazilian Portuguese interface (Pedro Zau). Chosen automatically when the system language is Portuguese; can be changed in Settings.*
- Kayıt ekranı son seçimleri hatırlıyor: kaynak türü, ekran, sistem sesi, kamera ve mikrofon (açık/kapalı ve cihaz), kare hızı, kalite ve geri sayım. Saklanan cihaz ya da ekran artık yoksa varsayılana dönülür; pencere ve bölge seçimi saklanmaz. *The recording screen remembers your last choices: source type, display, system audio, camera and microphone (on/off and device), frame rate, quality and countdown. A saved device or display that is gone falls back to the default; window and region choices are not saved.*

### Düzeltmeler / Fixes
- Kaydı silmek önce onay soruyor; sil düğmesi kayıt göstergesinde Bitir'den ayrıldı. *Deleting a recording asks first; the delete button sits apart from Finish in the recording indicator.*
- "Kaydı başlat" her pencere boyunda kaydırmadan görünüyor. *"Start recording" is visible without scrolling at every window size.*
- Pencere kaydında hiçbir pencere kendiliğinden seçilmiyor; bir pencere seçilene kadar düğme "Bir pencere seçin" diyor. *Window recording no longer picks a window by itself; until you choose one the button says "Choose a window".*
- Kaydedilen pencere kapanınca kayıt durur ve nedeni söylenir. *When the recorded window closes, the recording stops and the app says why.*
- Kayıt yalnızca seçilen kaynağı alır: seçilen pencere kapanır ya da ekran çıkarılırsa kayıt başka bir pencereye ya da ekrana geçmez. *A recording only captures the chosen source: if the window closes or the display is removed, it never switches to another window or display.*

## 0.2.2 — 2026-12-10

### Güvenlik / Security
- Electron 44.8.0'dan 44.12.2'ye güncellendi; Chromium'un güvenlik düzeltmeleri de bu sürümle geliyor. Electron'un ele geçirilen bazı sertifikalarla ilgili uyarısı (GHSA-jr5w-w6x2-84p9) Zeyvola'yı etkilemiyordu, çünkü uygulama hiçbir ağ bağlantısı kurmuyor; güncelleme önlem amaçlı. FFmpeg'in LGPL kaynak paketi yeni sürüm için yeniden üretildi. *Electron updated from 44.8.0 to 44.12.2, which also brings Chromium's security fixes. Electron's advisory about compromised certificates (GHSA-jr5w-w6x2-84p9) did not affect Zeyvola, since the app makes no network connections; the update is a precaution. The FFmpeg LGPL source bundle was regenerated for the new version.*

## 0.2.1 — 2026-12-10

### Düzeltmeler / Fixes
- Kamera artık ayna gibi çevrilmiyor. Kayıt ekranındaki kamera önizlemesi ve yeni projelerdeki kamera, kaydedilen dosyada ve başka kayıt uygulamalarında olduğu gibi görünüyor. Aynayla kaydedilmiş eski projeler olduğu gibi açılır; Kamera sekmesindeki Ayna görüntüsü anahtarı duruyor. *The camera is no longer flipped like a mirror. The camera preview on the recording screen and the camera in new projects look the way the recorded file and other recording apps show them. Older projects saved with mirroring open unchanged; the Mirror switch in the Camera tab is still there.*

## 0.2.0 — 2026-12-10

Kararlılık ve düzenleme sürümü: kayıt sırasındaki çökmeler, iptal ve çok kısa kayıtlar artık iz bırakmadan ya da kayıp olmadan ele alınıyor; zoom sırasında kamera yer açıyor. macOS (Apple Silicon ve Intel) ve Windows 10/11 x64.

*A stability and editing release: crashes during recording, cancelled and very short recordings are now handled without leftovers or loss, and the camera makes room while a zoom is on. macOS (Apple silicon and Intel) and Windows 10/11 x64.*

### Yenilikler / New
- Otomatik zoom sırasında kamera baloncuğu küçülüyor, zoom biterken onunla birlikte eski boyuna dönüyor. Varsayılan küçülme %75; Kamera › Zoom sırasında bölümünden kapatılabilir ya da ayarlanabilir. *While an automatic zoom is on, the camera bubble shrinks and grows back with it. The default is 75%; turn it off or adjust it in Camera › While zoomed.*
- Yeni projelerde kamera daire yerine yumuşak köşeli kare ve daha büyük (tuval yüksekliğinin %45'i); baloncuk tuvalin dışına taşmıyor. Daireyle kaydedilmiş eski projeler olduğu gibi açılır. *New projects show the camera as a larger square with soft corners (45% of the canvas height), and the bubble never sticks out of the canvas. Older projects saved with a circle open unchanged.*
- Kapanma günlüğü: uygulama beklenmedik şekilde kapanırsa ya da bir kayıt yarıda kalırsa nedeni bu bilgisayardaki bir günlük dosyasına yazılır (Ayarlar › Günlük klasörünü aç). Dosya hiçbir yere gönderilmez. *Crash log: if the app quits unexpectedly or a recording is cut short, the reason is written to a log file on this computer (Settings › Open log folder). It is never sent anywhere.*
- Zaman çizelgesindeki Mikrofon ve Sistem sesi satırları kaldırıldı; ses kaydı ve dışa aktarma değişmedi. *The Microphone and System audio rows were removed from the timeline; audio recording and export are unchanged.*

### Düzeltmeler / Fixes
- Kayıt sırasında uygulama çökerse kayıt açılışta projesine geri ekleniyor; kurtarılamıyorsa bu açıkça söyleniyor. *If the app crashes during a recording, the recording is added back to its project on the next launch; if it cannot be recovered, the app says so.*
- İptal edilen kaydın kamera, mikrofon ve ekran dosyaları siliniyor; boş proje kalmıyor. *Cancelling a recording deletes its camera, microphone and screen files and leaves no empty project.*
- Çok kısa bir kayıtta teknik hata metni yerine "Kayıt çok kısaydı; kaydedilmedi." yazıyor. *A very short recording shows "The recording was too short; nothing was saved." instead of a technical error.*
- Kayıt penceresinin çökmesi, iptal sırasındaki yarışlar ve kaydın kendiliğinden durması düzeltildi. *Fixed the recording window crashing, races while cancelling, and recordings stopping on their own.*
- Bozuk bir proje dosyası projeyi kaybettirmiyor; proje dosyaları yarıda kalmayacak biçimde yazılıyor. Windows'ta Media Foundation kaydının bitirilmesi düzeltildi. *A damaged project file no longer loses the project, and project files are written so that a cut-off write cannot corrupt them. Fixed finishing Media Foundation recordings on Windows.*
- Kayıt yardımcılarında 13 hata: Windows'ta sonsuza kadar dönebilen iki döngü, bellek sızıntıları, yarım kalan ses dosyasının başarılı sayılması, macOS'ta uygulama kapanınca yardımcının ölmesi ya da asılı kalması, kayıt dururken işaret koyunca çökme. *13 fixes in the recording helpers: two loops that could spin forever on Windows, memory leaks, a cut-off audio file reported as complete, the helper dying or hanging when the app quit on macOS, and a crash when adding a marker while stopping.*
- Zaman çizelgesinde blokların başına tıklanabiliyor; video eklenince çizelge yeni klibi gösteriyor; kaydın başında kamera siyah görünmüyor; kamerasız kayıtta Dinamik kamera aracı soluk ve nedenini söylüyor. *Block edges on the timeline can be clicked; adding a video scrolls the timeline to the new clip; the camera no longer shows black at the start of a recording; without a camera, the Dynamic camera tool is dimmed and says why.*

### Testler / Tests
- macOS ve Windows kayıt yardımcıları için ilk testler; çökme, iptal, başlamadan bitirme ve çok kısa kayıt senaryoları gerçek uygulamayla uçtan uca deneniyor; Windows'ta seçilen pencerenin gerçekten kaydedildiği denetleniyor. *First tests for the macOS and Windows recording helpers; crash, cancel, stop-before-start and very short recordings are tested end to end with the real app; on Windows, the test checks that the chosen window is the one recorded.*

## 0.1.0 — 2026-11-13

İlk sürüm. macOS (Apple Silicon ve Intel) ve Windows 10/11 x64. Windows'ta otomatik testler GitHub'ın Windows makinesinde geçti; uygulama gerçek bir Windows bilgisayarda kurulup kayıt yapılarak denendi. Her donanımda denenmedi.

*First release. macOS (Apple silicon and Intel) and Windows 10/11 x64. On Windows, the automated tests passed on GitHub's Windows machine, and the app was installed and used for recording on a real Windows PC; it has not been tried on every kind of hardware.*

### Özellikler / Features
- Ekran, kamera, mikrofon ve sistem sesi kaydı (ayrı izler; macOS kayıt yardımcısı, ScreenCaptureKit). *Screen, camera, microphone and system audio recording on separate tracks (macOS recording helper, ScreenCaptureKit).*
- Tıklamalardan ve imleç hareketinden otomatik zoom önerileri; elle düzenlenebilir. *Automatic zoom suggestions from clicks and pointer movement, editable by hand.*
- Zaman çizelgesi: kesme, bölme, video ekleme (MP4, MOV, WebM). *Timeline: trim, split, insert video (MP4, MOV, WebM).*
- Gizleme: buzlu cam, bulanıklık ya da piksel efekti; dışa aktarılan her kare bu efektlerden geçer. *Privacy masks: frosted glass, blur or pixelate; every exported frame goes through them.*
- Büyüteç: seçilen aralıklarda imleci takip eden mercek. *Magnifier: a lens that follows the pointer in selected ranges.*
- Temalar, arka plan, kamera yerleşimi; 16:9, 9:16, 1:1, 4:5 formatları. *Themes, backgrounds, camera layout; 16:9, 9:16, 1:1 and 4:5 formats.*
- Dışa aktarma: MP4 (H.264 + AAC, işletim sisteminin kodlayıcısıyla; QuickTime ve Windows'un oynatıcısı açar) ve WebM (VP9 + Opus), 1080p veya 4K, 30 veya 60 fps. *Export: MP4 (H.264 + AAC through the operating system's encoders; opens in QuickTime and Windows' player) and WebM (VP9 + Opus), 1080p or 4K, 30 or 60 fps.*
- Dışa aktarılan dosyanın klasörü ve adı sistemin kaydetme penceresinden seçilir; son seçilen klasör hatırlanır. İptal ya da hata yarım dosya bırakmaz. *Choose the export's folder and name in the system save dialog; the last folder is remembered. Cancelling or a failure leaves no partial file.*
- Dışa aktarma sürerken bilgisayar uyumaz; pencere ya da uygulama kapanırsa dışa aktarma iptal edilir. *The computer stays awake during an export; closing the window or the app cancels it.*
- Türkçe ve İngilizce arayüz. *Turkish and English interface.*

### Düzeltmeler / Fixes
- Önceki geliştirme sürümlerinde "MP4" seçeneği VP9 + Opus yazıyordu; QuickTime ve Windows'un oynatıcısı bu dosyaları yalnızca ses olarak açıyordu. MP4 artık H.264 + AAC. *Earlier development builds wrote VP9 + Opus as "MP4", which QuickTime and Windows' player opened as sound only. MP4 is now H.264 + AAC.*

### Bilinen sınırlar / Known limits
- Kayıt ekranında "Yedek" (tarayıcı) yöntemi seçilirse sistem sesi kaydedilmez ve imleç videoya gömülür. *With the "Fallback" (browser) recording method, system audio is not recorded and the cursor is part of the video.*
- MP4 dışa aktarma için ekran kartının H.264 kodlayıcısı yoksa: Windows'ta Windows'un yazılım kodlayıcısı kullanılır (daha yavaş); o da yoksa video WebM olarak kaydedilir ve bu açıkça söylenir. *If the graphics card has no H.264 encoder: on Windows, Windows' software encoder is used (slower); otherwise the video is saved as WebM and the app says so.*
