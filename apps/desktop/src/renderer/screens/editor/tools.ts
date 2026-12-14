import type { Project } from '@zeyvola/project-model';
import type { Tool } from '../../state/editor-store';
import type { IconName } from '../../ui/icons';
import { t } from '../../i18n';

/** Why `tool` cannot be used in this project (shown on the dimmed button and when it is pressed), or null. */
export function toolUnavailable(project: Project, tool: Tool): string | null {
  if (tool === 'camera' && !Object.values(project.recordings).some((r) => r.sources.camera)) {
    return t("Bu kayıtta kamera yok. Dinamik kamera, kamerayla yapılan kayıtlarda kullanılır.");
  }
  return null;
}

/** The editing tools under the preview; one the project cannot use is dimmed and says why. */
export function toolOptions(project: Project): { value: Tool; label: string; icon: IconName; unavailable?: string }[] {
  const tools: { value: Tool; label: string; icon: IconName }[] = [
    { value: 'select', label: t("Seç"), icon: 'cursor' },
    { value: 'zoom', label: t("Zoom"), icon: 'zoom' },
    { value: 'magnifier', label: t("Büyüteç"), icon: 'magnifier' },
    { value: 'camera', label: t("Dinamik kamera"), icon: 'camera' },
    { value: 'privacy', label: t("Gizle"), icon: 'privacy' },
    { value: 'cut', label: t("Kes"), icon: 'scissors' },
  ];
  return tools.map((o) => {
    const why = toolUnavailable(project, o.value);
    return why ? { ...o, unavailable: why } : o;
  });
}
