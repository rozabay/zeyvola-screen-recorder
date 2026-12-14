import { describe, expect, it } from 'vitest';
import { createProject, keepCameraInside, parseProject, resolveCamera, resolvedBaseCamera, serializeProject } from './index';

describe('kamera baloncuğunun varsayılanı', () => {
  it('yeni projede yumuşak köşeli kare ve 1080p\'de yüz okunacak kadar büyük', () => {
    const cam = createProject('Deneme').style.camera;
    expect(cam.shape).toBe('rounded');
    expect(cam.size).toBe(0.45);
    expect(cam.cornerRadius).toBe(0.1);
    const r = resolveCamera(cam, 16 / 9);
    expect(r.aspect).toBe(1);
    expect(r.radius).toBeCloseTo(0.1, 5);
    // 1080p: ~486 px tall, corners ~49 px.
    expect(Math.round(r.size * 1080)).toBe(486);
    expect(Math.round(r.size * 1080 * r.radius)).toBe(49);
  });

  it('hiçbir en-boy oranı kendiliğinden daireye dönmüyor', () => {
    const p = createProject('Deneme');
    for (const v of p.variants) expect(resolvedBaseCamera(p, v).shape, v.name).not.toBe('circle');
  });

  it('köşeli baloncuk 16:9 tuvalde sağ altta, kenarlardan ~38 px içeride', () => {
    const p = createProject('Deneme');
    const v = p.variants.find((x) => x.name === '16:9')!;
    const c = resolveCamera(resolvedBaseCamera(p, v), 16 / 9);
    const h = c.size * v.height;
    const w = h * c.aspect;
    const left = c.position.x * v.width - w / 2;
    const top = c.position.y * v.height - h / 2;
    expect(left).toBeGreaterThan(0);
    expect(top).toBeGreaterThan(0);
    expect(Math.abs(v.width - (left + w) - 38)).toBeLessThan(3);
    expect(Math.abs(v.height - (top + h) - 38)).toBeLessThan(3);
    // Already inside: keeping it inside leaves it where it is.
    const rect = { x: left, y: top, w, h };
    const kept = keepCameraInside(rect, v.width, v.height);
    expect(kept.x).toBeCloseTo(rect.x, 6);
    expect(kept.y).toBeCloseTo(rect.y, 6);
  });

  it('köşe düğmesindeki büyük baloncuk kesilmiyor, kenardan boşluk bırakıyor', () => {
    // "Sağ alt" puts the center at (0.885, 0.8); a 0.45 bubble would stick out of a 1920×1080 canvas.
    const h = 0.45 * 1080;
    const r = keepCameraInside({ x: 0.885 * 1920 - h / 2, y: 0.8 * 1080 - h / 2, w: h, h }, 1920, 1080);
    const m = 0.035 * 1080;
    expect(r.x + r.w).toBeCloseTo(1920 - m, 6);
    expect(r.y + r.h).toBeCloseTo(1080 - m, 6);
    expect(r.w).toBe(h);
  });

  it('eski varsayılan (daire, %27) olduğu yerde kalıyor', () => {
    const h = 0.27 * 1080;
    const rect = { x: 0.885 * 1920 - h / 2, y: 0.8 * 1080 - h / 2, w: h, h };
    expect(keepCameraInside(rect, 1920, 1080)).toEqual(rect);
  });

  it('kenar boşluklarına sığmayan baloncuk ortalanıyor', () => {
    const r = keepCameraInside({ x: 900, y: 10, w: 1060, h: 1060 }, 1920, 1080);
    expect(r.y).toBeCloseTo(10, 6);
    expect(r.x).toBeCloseTo(860 - 37.8, 6);
  });

  it('yeni projede kamera aynalanmıyor, kaydedilen dosyadaki gibi görünüyor', () => {
    expect(createProject('Deneme').style.camera.mirror).toBe(false);
    const p = createProject('Deneme');
    for (const v of p.variants) expect(resolveCamera(resolvedBaseCamera(p, v), 16 / 9).mirror, v.name).toBe(false);
  });

  it('aynayla kaydedilmiş eski proje aynalı açılıyor', () => {
    const p = createProject('Eski');
    p.style.camera = { ...p.style.camera, mirror: true };
    expect(parseProject(JSON.parse(serializeProject(p))).style.camera.mirror).toBe(true);
  });

  it('daireyle kaydedilmiş eski proje daire olarak açılıyor', () => {
    const p = createProject('Eski');
    p.style.camera = { ...p.style.camera, shape: 'circle', size: 0.27, cornerRadius: 0.22 };
    const back = parseProject(JSON.parse(serializeProject(p)));
    expect(back.style.camera.shape).toBe('circle');
    expect(back.style.camera.size).toBe(0.27);
  });
});
