import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { CaptureState } from '@zeyvola/protocol';
import { api } from './api';
import { initI18n, t, useLang } from './i18n';
import { Icon } from './ui/icons';
import { keyLabel, RECORDING_KEYS } from './ui/keys';
import './styles/tokens.css';
import './styles/hud.css';

function Hud() {
  useLang();
  const [s, setS] = useState<CaptureState | null>(null);
  /** "Kaydı sil?" is on screen: the recording goes on until it is answered. */
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    void api.captureState().then(setS);
    return api.onCaptureState(setS);
  }, []);
  // A question left open never carries over: the recording was finished, or a new one began.
  const live = s?.phase === 'recording' || s?.phase === 'paused';
  useEffect(() => { if (!live) setConfirming(false); }, [live]);
  if (!s) return null;
  if (s.phase === 'countdown') {
    // Nothing is recorded yet, so this cancel needs no question.
    return (
      <div className="hud hud-countdown drag">
        <span className="count" key={s.countdown}>{s.countdown}</span>
        <span>{t("Kayıt başlıyor")}</span>
        <button type="button" className="hud-btn no-drag" onClick={() => void api.cancelCapture()} title={t("İptal")}><Icon name="close" size={16} /></button>
      </div>
    );
  }
  if (confirming && live) {
    // Usage test, 2026-12-10: the cancel button sat right next to Finish and deleted the recording
    // at once. Now it asks first, and the recording keeps running meanwhile.
    return (
      <div className="hud hud-confirm drag" role="alertdialog" aria-label={t("Kaydı sil?")}>
        <span className="rec-dot" />
        <span className="confirm-text"><strong>{t("Kaydı sil?")}</strong><span>{t("Bu geri alınamaz.")}</span></span>
        <button type="button" className="hud-btn keep no-drag" onClick={() => setConfirming(false)}>{t("Kayda devam et")}</button>
        <button type="button" className="hud-btn danger no-drag" onClick={() => { setConfirming(false); void api.cancelCapture(); }}><Icon name="trash" size={15} /><span>{t("Sil")}</span></button>
      </div>
    );
  }
  const sec = Math.floor(s.elapsedMs / 1000);
  const time = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
  const paused = s.phase === 'paused';
  return (
    <div className={`hud drag${paused ? ' is-paused' : ''}`}>
      {/* At the far end from Finish, behind a divider, and it asks first. */}
      <button type="button" className="hud-btn discard no-drag" onClick={() => setConfirming(true)} title={t("Kaydı sil")} aria-label={t("Kaydı sil")} disabled={!live}><Icon name="trash" size={15} /></button>
      <span className="sep" />
      <span className="rec-dot" />
      <span className="time mono">{time}</span>
      <span className="level" aria-label={t("Mikrofon seviyesi")}><span style={{ transform: `scaleX(${Math.max(0.04, s.micLevel)})` }} /></span>
      {/* Pause, marker and Finish keep to the right end, where Finish has always been. */}
      <span className="sep push" />
      {paused
        ? <button type="button" className="hud-btn no-drag" onClick={() => void api.resumeCapture()} title={t("Devam et ({key})", { key: keyLabel(RECORDING_KEYS.pause) })}><Icon name="play" size={16} /></button>
        : <button type="button" className="hud-btn no-drag" onClick={() => void api.pauseCapture()} title={t("Duraklat ({key})", { key: keyLabel(RECORDING_KEYS.pause) })} disabled={s.phase !== 'recording'}><Icon name="pause" size={16} /></button>}
      <button type="button" className="hud-btn no-drag" onClick={() => void api.markCapture()} title={t("İşaret koy ({key})", { key: keyLabel(RECORDING_KEYS.mark) })} disabled={s.phase !== 'recording'}><Icon name="marker" size={16} /></button>
      <button type="button" className="hud-btn stop no-drag" onClick={() => void api.stopCapture()} title={t("Bitir ({key})", { key: keyLabel(RECORDING_KEYS.stop) })} disabled={s.phase === 'finishing'}><Icon name="stop" size={16} /><span>{t("Bitir")}</span></button>
    </div>
  );
}

void initI18n().finally(() => createRoot(document.getElementById('root')!).render(<StrictMode><Hud /></StrictMode>));
