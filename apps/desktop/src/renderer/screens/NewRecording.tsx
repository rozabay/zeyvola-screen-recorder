import { useCallback, useEffect, useRef, useState } from 'react';
import type { BackendInfo, CaptureConfig, PermissionInfo, RecordingSetup, SourceInfo } from '@zeyvola/protocol';
import { api } from '../api';
import { FIRST_SETUP, initialSource, missingChoice, pickDevice, sourcesFor, type SetupKind } from '../recording-setup';
import { Badge, Button, IconButton, Segmented, Select, Toggle } from '../ui/controls';
import { Icon } from '../ui/icons';
import { keyLabel, RECORDING_KEYS } from '../ui/keys';
import { t } from '../i18n';

type Kind = SetupKind;
interface Region { x: number; y: number; w: number; h: number }

/**
 * What to say when the source list came back empty. Only macOS has a permission pane for it;
 * on Linux X11 the list is empty when the X server is not reachable, and on Wayland this message
 * is not reached at all (the list is built from the displays).
 */
function missingSourcesNote(): string {
  switch (window.zeyvola.platform) {
    case 'darwin':
      return t("Kaynak bulunamadı. macOS'ta Sistem Ayarları › Gizlilik ve Güvenlik › Ekran Kaydı bölümünden izin vermeniz gerekebilir.");
    case 'linux':
      return t("Kaynak bulunamadı. X11 görüntü sunucusuna erişilebildiğinden emin olun (uzak bir oturumda DISPLAY ayarını kontrol edin).");
    default:
      return t("Kaynak bulunamadı.");
  }
}

function useDevices(kind: 'videoinput' | 'audioinput', enabled: boolean) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const refresh = useCallback(async () => {
    const all = await navigator.mediaDevices.enumerateDevices();
    setDevices(all.filter((d) => d.kind === kind && d.deviceId));
  }, [kind]);
  useEffect(() => {
    if (!enabled) return;
    void refresh();
    navigator.mediaDevices.addEventListener('devicechange', refresh);
    return () => navigator.mediaDevices.removeEventListener('devicechange', refresh);
  }, [enabled, refresh]);
  return { devices, refresh };
}

type SetupProps = { initialKind?: Kind; onBack: () => void; onStarted: () => void };

/** The setup screen opens once the last recording's choices are read from the app's settings. */
export function NewRecording(props: SetupProps) {
  const [saved, setSaved] = useState<RecordingSetup | null>(null);
  useEffect(() => {
    let live = true;
    void api.recordingSetup().then((s) => { if (live) setSaved(s); }, () => { if (live) setSaved({ ...FIRST_SETUP }); });
    return () => { live = false; };
  }, []);
  if (!saved) return <div className="new-recording"><div className="loading-line" /></div>;
  return <RecordingSetupScreen {...props} saved={saved} />;
}

function RecordingSetupScreen(props: SetupProps & { saved: RecordingSetup }) {
  const { saved } = props;
  // A kind picked on the home screen wins over the one saved.
  const [kind, setKindState] = useState<Kind>(props.initialKind ?? saved.kind);
  const [sources, setSources] = useState<SourceInfo[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  /** The display chosen for a display or region recording; kept while a window is being picked. */
  const [displayId, setDisplayId] = useState<string | null>(saved.displayId);
  const [region, setRegion] = useState<Region | null>(null);
  const [perms, setPerms] = useState<PermissionInfo | null>(null);
  const [backends, setBackends] = useState<BackendInfo[]>([]);
  const [backend, setBackend] = useState<'auto' | 'native' | 'web'>('auto');
  const [cameraOn, setCameraOnState] = useState(saved.cameraOn);
  const [micOn, setMicOnState] = useState(saved.micOn);
  const [cameraId, setCameraIdState] = useState<string>('');
  const [micId, setMicIdState] = useState<string>('');
  const [systemAudio, setSystemAudioState] = useState(saved.systemAudio);
  const [fps, setFpsState] = useState<30 | 60>(saved.fps);
  const [quality, setQualityState] = useState<'standard' | 'high' | 'max'>(saved.quality);
  const [countdown, setCountdownState] = useState<0 | 3 | 5>(saved.countdown);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [level, setLevel] = useState(0);
  // Linux under Wayland: screens come from the system's sharing dialog, windows cannot be recorded.
  const [wayland, setWayland] = useState(false);
  const camVideo = useRef<HTMLVideoElement>(null);
  const streams = useRef<MediaStream[]>([]);
  const cams = useDevices('videoinput', cameraOn);
  const mics = useDevices('audioinput', micOn);

  // What the next setup starts from: updated by the person's own choices here (and at start), never
  // by a fallback. A saved camera that is unplugged today is still tried next time.
  const remembered = useRef<RecordingSetup>(saved);
  const remember = (patch: Partial<RecordingSetup>) => {
    remembered.current = { ...remembered.current, ...patch };
    void api.saveRecordingSetup(remembered.current).catch(() => undefined);
  };
  const deviceLabel = (list: MediaDeviceInfo[], id: string) => list.find((d) => d.deviceId === id)?.label || null;
  const setKind = (k: Kind) => { setKindState(k); remember({ kind: k }); };
  const selectSource = (id: string) => {
    setSelected(id);
    const s = sources?.find((x) => x.id === id);
    if (s?.kind === 'display') { setDisplayId(s.displayId ?? null); remember({ displayId: s.displayId ?? null }); }
  };
  const setCameraOn = (on: boolean) => { setCameraOnState(on); remember({ cameraOn: on }); };
  const setMicOn = (on: boolean) => { setMicOnState(on); remember({ micOn: on }); };
  const setCameraId = (id: string) => { setCameraIdState(id); remember({ cameraId: id, cameraLabel: deviceLabel(cams.devices, id) }); };
  const setMicId = (id: string) => { setMicIdState(id); remember({ micId: id, micLabel: deviceLabel(mics.devices, id) }); };
  const setSystemAudio = (on: boolean) => { setSystemAudioState(on); remember({ systemAudio: on }); };
  const setFps = (v: 30 | 60) => { setFpsState(v); remember({ fps: v }); };
  const setQuality = (v: 'standard' | 'high' | 'max') => { setQualityState(v); remember({ quality: v }); };
  const setCountdown = (v: 0 | 3 | 5) => { setCountdownState(v); remember({ countdown: v }); };

  const loadSources = useCallback(async () => {
    setSources(null);
    try {
      const list = await api.sources();
      setSources(list);
      setPerms(await api.permissions());
    } catch (e) {
      // Without screen recording permission the system refuses the list. Show the permission note
      // instead of loading forever; any other failure is reported as it is.
      setSources([]);
      const p = await api.permissions().catch(() => null);
      setPerms(p);
      if (p?.screen === 'granted') setError(t("Kaynaklar alınamadı: {msg}", { msg: (e as Error).message }));
    }
  }, []);

  useEffect(() => {
    void loadSources();
    void api.backends().then(setBackends);
    void api.appInfo().then((i) => setWayland(!!i.linuxWayland));
  }, [loadSources]);

  const visible = sourcesFor(kind, sources ?? []);
  // A window stays unselected until the person picks one; a display starts on the one used last.
  useEffect(() => {
    if (!visible.some((s) => s.id === selected)) setSelected(initialSource(kind, visible, displayId));
  }, [kind, sources]); // eslint-disable-line react-hooks/exhaustive-deps

  // The saved camera and microphone, or the default ones when they are not connected (or not any more).
  useEffect(() => {
    if (cams.devices.length && !cams.devices.some((d) => d.deviceId === cameraId)) setCameraIdState(pickDevice(cams.devices, remembered.current.cameraId, remembered.current.cameraLabel));
  }, [cams.devices, cameraId]);
  useEffect(() => {
    if (mics.devices.length && !mics.devices.some((d) => d.deviceId === micId)) setMicIdState(pickDevice(mics.devices, remembered.current.micId, remembered.current.micLabel));
  }, [mics.devices, micId]);

  const stopPreviews = () => {
    for (const s of streams.current) for (const t of s.getTracks()) t.stop();
    streams.current = [];
  };

  // The preview keeps the camera on until the recorder has opened and warmed it up, so the
  // device never switches off between preview and recording. If the recorder cannot open a
  // device the preview holds (exclusive cameras on Windows), it asks us to let go.
  useEffect(() => {
    const offState = api.onCaptureState((s) => {
      if (s.devicesReady || s.phase === 'recording') stopPreviews();
      if (s.phase === 'error' || s.phase === 'idle') setStarting(false);
    });
    const offRelease = api.onReleaseDevices(stopPreviews);
    return () => { offState(); offRelease(); };
  }, []);

  // Camera preview (released before recording so the capture backend can open the device).
  useEffect(() => {
    if (!cameraOn) return;
    let stream: MediaStream | null = null;
    let cancelled = false;
    void navigator.mediaDevices.getUserMedia({ video: cameraId ? { deviceId: { exact: cameraId }, width: { ideal: 640 } } : { width: { ideal: 640 } } })
      .then((s) => {
        if (cancelled) { s.getTracks().forEach((t) => t.stop()); return; }
        stream = s;
        streams.current.push(s);
        if (camVideo.current) camVideo.current.srcObject = s;
        void cams.refresh();
        // The preview runs, so access was granted (perhaps just now, in the system's own dialog).
        setPerms((p) => (p ? { ...p, camera: 'granted' } : p));
      })
      .catch(() => setPerms((p) => (p ? { ...p, camera: 'denied' } : p)));
    return () => { cancelled = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [cameraOn, cameraId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Microphone level meter.
  useEffect(() => {
    if (!micOn) { setLevel(0); return; }
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let raf = 0;
    let cancelled = false;
    void navigator.mediaDevices.getUserMedia({ audio: micId ? { deviceId: { exact: micId } } : true }).then((s) => {
      if (cancelled) { s.getTracks().forEach((t) => t.stop()); return; }
      stream = s;
      streams.current.push(s);
      void mics.refresh();
      setPerms((p) => (p ? { ...p, microphone: 'granted' } : p));
      ctx = new AudioContext();
      const an = ctx.createAnalyser();
      an.fftSize = 1024;
      ctx.createMediaStreamSource(s).connect(an);
      const data = new Float32Array(an.fftSize);
      const tick = () => {
        an.getFloatTimeDomainData(data);
        let sum = 0;
        for (const v of data) sum += v * v;
        setLevel(Math.min(1, Math.sqrt(sum / data.length) * 4));
        raf = requestAnimationFrame(tick);
      };
      tick();
    }).catch(() => setPerms((p) => (p ? { ...p, microphone: 'denied' } : p)));
    return () => { cancelled = true; cancelAnimationFrame(raf); stream?.getTracks().forEach((t) => t.stop()); void ctx?.close(); };
  }, [micOn, micId]); // eslint-disable-line react-hooks/exhaustive-deps

  const native = backends.find((b) => b.id !== 'web');
  const effective = backend === 'web' || (backend === 'auto' && !native?.available) ? backends.find((b) => b.id === 'web') : native;
  const systemAudioSupported = !!effective?.capabilities.systemAudio;
  const source = visible.find((s) => s.id === selected);
  const missing = missingChoice(kind, !!source, !!region);
  // Linux under Wayland: no window recording, and no region on a screen whose place on the desktop is
  // unknown. The notes above the list say why; there is nothing to pick that would change it.
  const unavailable = (wayland && kind === 'window') || (kind === 'region' && !!source && !source.bounds);

  const start = async () => {
    if (!source || missing || unavailable) return;
    setError(null);
    setStarting(true);
    const cam = cams.devices.find((d) => d.deviceId === cameraId);
    const mic = mics.devices.find((d) => d.deviceId === micId);
    // The next setup starts from what this recording used (not which window or area: see RecordingSetup).
    remember({
      kind, ...(kind !== 'window' ? { displayId: source.displayId ?? null } : {}),
      ...(cam ? { cameraId: cam.deviceId, cameraLabel: cam.label || null } : {}),
      ...(mic ? { micId: mic.deviceId, micLabel: mic.label || null } : {}),
    });
    const r = kind === 'region' && region && source.bounds
      ? { x: Math.round(region.x * source.bounds.w), y: Math.round(region.y * source.bounds.h), w: Math.round(region.w * source.bounds.w), h: Math.round(region.h * source.bounds.h) }
      : undefined;
    const config: CaptureConfig = {
      target: { kind, sourceId: source.id, displayId: source.displayId, label: source.name, ...(r ? { region: r } : {}) },
      cameraDeviceId: cameraOn && cam ? cam.deviceId : null,
      cameraLabel: cameraOn && cam ? cam.label : null,
      micDeviceId: micOn && mic ? mic.deviceId : null,
      micLabel: micOn && mic ? mic.label : null,
      systemAudio: systemAudio && systemAudioSupported,
      fps, quality, countdown, backend,
    };
    try {
      props.onStarted();
      await api.startCapture(config);
    } catch (e) {
      setError((e as Error).message);
      setStarting(false);
    }
  };

  /** Runs a permission action and shows its reason when the system has nothing to open (Linux). */
  const openSettings = (pane: 'screen' | 'camera' | 'microphone' | 'input') => {
    setError(null);
    api.openPermissionSettings(pane).catch((e: Error) => setError(e.message));
  };

  const permRow = (label: string, key: keyof PermissionInfo, pane: 'screen' | 'camera' | 'microphone' | 'input') => {
    const st = perms?.[key] ?? 'unknown';
    const ok = st === 'granted';
    return (
      <div className="perm-row">
        <span className={`perm-dot is-${ok ? 'ok' : st === 'denied' ? 'bad' : 'unknown'}`} />
        <span>{label}</span>
        <small className="muted">{ok ? t("İzin var") : st === 'denied' ? t("Reddedildi") : st === 'not-determined' ? t("Sorulmadı") : t("Bilinmiyor")}</small>
        {!ok && <button type="button" className="link" onClick={() => openSettings(pane)}>{t("Ayarları aç")}</button>}
      </div>
    );
  };

  return (
    <div className="new-recording">
      <header className="page-head">
        <IconButton icon="back" label={t("Geri")} onClick={() => { stopPreviews(); props.onBack(); }} />
        <h1>{t("Yeni kayıt")}</h1>
      </header>
      <div className="nr-grid">
        <section className="nr-sources">
          <div className="nr-toolbar">
            <Segmented<Kind> value={kind} onChange={setKind} label={t("Kayıt türü")}
              options={[{ value: 'display', label: t("Ekran"), icon: 'screen' }, { value: 'window', label: t("Pencere"), icon: 'window' }, { value: 'region', label: t("Bölge"), icon: 'region' }]} />
            <IconButton icon="refresh" label={t("Kaynakları yenile")} onClick={() => void loadSources()} />
          </div>
          {sources === null && <div className="loading-line" />}
          {wayland && kind === 'window' && (
            <div className="note is-warning"><Icon name="warning" size={14} />
              {t("Wayland oturumunda pencere kaydı yok: sistemin paylaşım penceresi uygulamalara pencerenin yerini ve fare imlecini vermiyor. Ekranı ya da bir bölgeyi kaydedin; pencere kaydı için oturumu X11 ile açın (giriş ekranında ör. \"Ubuntu on Xorg\").")}
            </div>
          )}
          {wayland && kind !== 'window' && visible.length > 0 && (
            <p className="muted small">{t("Wayland: ekranlar burada listelenir. Neyin paylaşılacağı kayıt başlarken sistemin penceresinde sorulur.")}</p>
          )}
          {kind === 'region' && source && !source.bounds && (
            <div className="note is-warning"><Icon name="warning" size={14} />
              {t("Bu ekranın masaüstündeki yeri bilinmiyor (Wayland, birden çok ekran); bölge seçilemez. Ekranın tamamını kaydedin.")}
            </div>
          )}
          {sources && visible.length === 0 && !(wayland && kind === 'window') && (
            <div className="note is-warning"><Icon name="warning" size={14} />
              {perms?.screen === 'denied'
                ? t("Ekran kaydı izni yok. Sistem Ayarları › Gizlilik ve Güvenlik › Ekran ve Sistem Ses Kaydı bölümünde Zeyvola'yı açın, sonra Zeyvola'yı yeniden başlatın. Zeyvola listede açık görünüyorsa (ör. bir güncellemeden sonra), onu \"–\" ile listeden kaldırıp yeniden izin verin.")
                : missingSourcesNote()}
              <button type="button" className="link" onClick={() => openSettings('screen')}>{t("Ayarları aç")}</button>
              {perms?.screen === 'denied' && <button type="button" className="link" onClick={() => void api.relaunch()}>{t("Yeniden başlat")}</button>}
            </div>
          )}
          {kind === 'region' && source ? (
            <RegionPicker source={source} region={region} onChange={setRegion} others={visible} onSelect={selectSource} />
          ) : (
            <div className="source-grid">
              {visible.map((s) => (
                <button key={s.id} type="button" className={`source-card${s.id === selected ? ' is-on' : ''}`} aria-pressed={s.id === selected} onClick={() => selectSource(s.id)}>
                  <span className="source-thumb">{s.thumbnail ? <img src={s.thumbnail} alt="" /> : <Icon name={s.kind === 'window' ? 'window' : 'screen'} size={28} />}</span>
                  <span className="source-name">{s.appIcon && <img src={s.appIcon} alt="" className="app-icon" />}{s.name}</span>
                </button>
              ))}
            </div>
          )}
        </section>

        <aside className="nr-side">
          <div className="nr-card">
            <header><Icon name="camera" size={16} /><strong>{t("Kamera")}</strong><Toggle label="" checked={cameraOn} onChange={setCameraOn} /></header>
            {cameraOn && (
              <>
                <div className="cam-preview"><video ref={camVideo} autoPlay muted playsInline /></div>
                <Select label={t("Aygıt")} value={cameraId} onChange={setCameraId} options={cams.devices.map((d) => ({ value: d.deviceId, label: d.label || t("Kamera") }))} />
                <p className="muted small">{t("Kamera ekrandan ayrı kaydedilir; konumu ve şekli sonradan değişir.")}</p>
              </>
            )}
          </div>
          <div className="nr-card">
            <header><Icon name="mic" size={16} /><strong>{t("Mikrofon")}</strong><Toggle label="" checked={micOn} onChange={setMicOn} /></header>
            {micOn && (
              <>
                <Select label={t("Aygıt")} value={micId} onChange={setMicId} options={mics.devices.map((d) => ({ value: d.deviceId, label: d.label || t("Mikrofon") }))} />
                <div className="meter" aria-label={t("Mikrofon seviyesi")}><span style={{ width: `${level * 100}%` }} /></div>
              </>
            )}
          </div>
          <div className="nr-card">
            <header><Icon name="speaker" size={16} /><strong>{t("Sistem sesi")}</strong><Toggle label="" checked={systemAudio && systemAudioSupported} disabled={!systemAudioSupported} onChange={setSystemAudio} /></header>
            {!systemAudioSupported && (
              <p className="muted small">
                {window.zeyvola.platform === 'darwin'
                  ? t("macOS’ta bilgisayarın kendi sesi bu sürümde kaydedilemiyor. Mikrofon, kamera ve ekran kaydı normal çalışır.")
                  : window.zeyvola.platform === 'linux'
                  ? t("Linux’ta bilgisayarın kendi sesi bu sürümde kaydedilemiyor. Mikrofon, kamera ve ekran kaydı normal çalışır.")
                  : t("Bu kayıt yönteminde bilgisayarın sesi kaydedilemiyor.")}
              </p>
            )}
          </div>
          <div className="nr-card">
            <header><Icon name="sliders" size={16} /><strong>{t("Kalite")}</strong></header>
            <Segmented<'30' | '60'> size="sm" label={t("Kare hızı")} value={String(fps) as '30' | '60'} onChange={(v) => setFps(Number(v) as 30 | 60)} options={[{ value: '30', label: t("30 fps") }, { value: '60', label: t("60 fps") }]} />
            <Segmented<'standard' | 'high' | 'max'> size="sm" label={t("Kalite")} value={quality} onChange={setQuality} options={[{ value: 'standard', label: t("Standart") }, { value: 'high', label: t("Yüksek") }, { value: 'max', label: t("En yüksek") }]} />
            <Segmented<'0' | '3' | '5'> size="sm" label={t("Geri sayım")} value={String(countdown) as '0' | '3' | '5'} onChange={(v) => setCountdown(Number(v) as 0 | 3 | 5)} options={[{ value: '0', label: t("Yok") }, { value: '3', label: t("3 sn") }, { value: '5', label: t("5 sn") }]} />
          </div>
          <div className="nr-card">
            <header><Icon name="info" size={16} /><strong>{t("Kayıt yöntemi")}</strong></header>
            <Segmented<'auto' | 'native' | 'web'> size="sm" label={t("Yöntem")} value={backend} onChange={setBackend}
              options={[{ value: 'auto', label: t("Otomatik") }, { value: 'native', label: t("Yerel"), unavailable: native && !native.available ? (native.reason || t("Yerel kayıt kullanılamıyor")) : undefined }, { value: 'web', label: t("Yedek") }]} />
            <div className="backend-info">
              {effective && (
                <>
                  <Badge tone={effective.id === 'web' ? 'warning' : 'success'}>{effective.id === 'web' ? t("Tarayıcı yedek kaydı") : t("Yerel kayıt")}</Badge>
                  <ul className="caps">
                    <li className={effective.capabilities.separateCursor ? 'ok' : ''}>{t("İmleç ayrı kayıt")}</li>
                    <li className={effective.capabilities.clicks ? 'ok' : ''}>{t("Tıklama verisi (otomatik zoom)")}</li>
                    <li className={effective.capabilities.systemAudio ? 'ok' : ''}>{t("Sistem sesi")}</li>
                  </ul>
                </>
              )}
              {native && !native.available && <p className="muted small">{native.reason}</p>}
            </div>
          </div>
          {window.zeyvola.platform === 'darwin' && (
            <div className="nr-card perms">
              <header><Icon name="shield" size={16} /><strong>{t("İzinler")}</strong></header>
              {permRow(t("Ekran kaydı"), 'screen', 'screen')}
              {permRow(t("Kamera"), 'camera', 'camera')}
              {permRow(t("Mikrofon"), 'microphone', 'microphone')}
            </div>
          )}
          {/* Stays at the bottom of the window however tall the column is (usage test, 2026-12-10:
              at 1400×860 it was below the fold). */}
          <div className="nr-start">
            {error && <p className="note is-error"><Icon name="warning" size={14} />{error}</p>}
            <Button variant="record" size="lg" icon="record" wide onClick={start} disabled={!!missing || unavailable || starting}>
              {starting ? t("Kamera ve kayıt hazırlanıyor…") : missing === 'window' && !unavailable ? t("Bir pencere seçin") : t("Kaydı başlat")}
            </Button>
            <p className="muted small center">{t("Kayıt sırasında:")} <kbd className="kbd">{keyLabel(RECORDING_KEYS.stop)}</kbd> {t("bitir ·")} <kbd className="kbd">{keyLabel(RECORDING_KEYS.pause)}</kbd> {t("duraklat ·")} <kbd className="kbd">{keyLabel(RECORDING_KEYS.mark)}</kbd> {t("işaret")}</p>
          </div>
        </aside>
      </div>
    </div>
  );
}

function RegionPicker(props: { source: SourceInfo; region: Region | null; onChange: (r: Region | null) => void; others: SourceInfo[]; onSelect: (id: string) => void }) {
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [lock, setLock] = useState<'free' | '16:9' | '9:16' | '1:1'>('16:9');
  const ref = useRef<HTMLDivElement>(null);
  const b = props.source.bounds;
  const displayAspect = b ? b.w / b.h : 16 / 9;
  const ratio = lock === 'free' ? null : lock === '16:9' ? 16 / 9 : lock === '9:16' ? 9 / 16 : 1;
  const pt = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const update = (a: { x: number; y: number }, c: { x: number; y: number }) => {
    let w = Math.abs(c.x - a.x);
    let h = Math.abs(c.y - a.y);
    if (ratio) {
      // Normalized units: width fraction × display aspect = pixel aspect.
      const want = ratio / displayAspect;
      if (w / Math.max(h, 1e-6) > want) w = h * want; else h = w / want;
    }
    const x = c.x >= a.x ? a.x : a.x - w;
    const y = c.y >= a.y ? a.y : a.y - h;
    props.onChange({ x, y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y) });
  };
  return (
    <div className="region-picker">
      <div className="nr-toolbar">
        <Select label={t("Ekran")} value={props.source.id} onChange={props.onSelect} options={props.others.map((s) => ({ value: s.id, label: s.name }))} />
        <Segmented<'free' | '16:9' | '9:16' | '1:1'> size="sm" label={t("Oran")} value={lock} onChange={setLock}
          options={[{ value: '16:9', label: '16:9' }, { value: '9:16', label: '9:16' }, { value: '1:1', label: '1:1' }, { value: 'free', label: t("Serbest") }]} />
      </div>
      <div
        ref={ref}
        className="region-canvas"
        style={{ aspectRatio: String(displayAspect) }}
        onPointerDown={(e) => { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); const p = pt(e); setDrag(p); props.onChange({ x: p.x, y: p.y, w: 0, h: 0 }); }}
        onPointerMove={(e) => { if (drag) update(drag, pt(e)); }}
        onPointerUp={() => { setDrag(null); if (props.region && (props.region.w < 0.02 || props.region.h < 0.02)) props.onChange(null); }}
      >
        {props.source.thumbnail && <img src={props.source.thumbnail} alt="" draggable={false} />}
        {props.region && (
          <span className="region-rect" style={{ left: `${props.region.x * 100}%`, top: `${props.region.y * 100}%`, width: `${props.region.w * 100}%`, height: `${props.region.h * 100}%` }}>
            {b && <small className="mono">{Math.round(props.region.w * b.w)}×{Math.round(props.region.h * b.h)}</small>}
          </span>
        )}
        {!props.region && <span className="region-hint">{t("Kaydedilecek alanı sürükleyerek seçin")}</span>}
      </div>
    </div>
  );
}
