import { listAreas } from './haRegistry.js';
import { readTheaterModeConfig } from './servicesConfig.js';
import { readAmbientLightingConfig } from './ambientLightingConfig.js';
import { runTheaterModeForArea } from './theaterMode.js';

export type AutomationPresetKind = 'run' | 'wizard';

export type AutomationPreset = {
  id: string;
  label: string;
  description: string;
  kind: AutomationPresetKind;
  enabled: boolean;
  requiresArea?: boolean;
  meta?: Record<string, unknown>;
};

export type AutomationArea = {
  id: string;
  name: string;
};

const REASON_LABELS: Record<string, string> = {
  disabled: 'Automation is disabled in config',
  no_ha_token: 'Home Assistant is not configured',
  no_lights_in_area: 'No lights found in that room',
  lights_not_exposed_in_ha:
    'Smart lights are in that room but HA has no controllable light entities yet (check Tuya/Dirigera setup)',
  no_dimmable_lights: 'No dimmable white lights found in that room',
  only_color_lights: 'Only color ambient lights are in that room',
  area_required: 'Pick a room first',
  unknown: 'Could not run automation',
};

export function automationRunMessage(result: {
  applied: boolean;
  reason?: string;
}): string {
  if (result.applied) return 'Started';
  return REASON_LABELS[result.reason || ''] || result.reason || REASON_LABELS.unknown;
}

export async function listAutomationPresets(): Promise<AutomationPreset[]> {
  const theater = readTheaterModeConfig();
  return [
    {
      id: 'relax',
      label: 'Relax',
      description: 'Dim lights and start synced playback — fireplace, rain, audiobook, and more.',
      kind: 'wizard',
      enabled: true,
    },
    {
      id: 'theater_mode',
      label: 'Theater mode',
      description: `Dim non-ambient room lights to ${theater.brightnessPct}% for watching media. Color bars follow Now Playing themes at 25% instead.${
        theater.nightOnly ? ' Auto-runs at night on launch; manual runs work any time.' : ''
      }`,
      kind: 'run',
      enabled: theater.enabled,
      requiresArea: true,
      meta: {
        brightnessPct: theater.brightnessPct,
        nightOnly: theater.nightOnly,
      },
    },
    {
      id: 'ambient_themed',
      label: 'Now Playing lights',
      description:
        'Apply the current Now Playing poster colors to configured ambient bars (Game Room).',
      kind: 'run',
      enabled: readAmbientLightingConfig().enabled,
      requiresArea: false,
    },
  ];
}

export async function listAutomationAreas(): Promise<AutomationArea[]> {
  const areas = await listAreas();
  return areas.map((a) => ({ id: a.area_id, name: a.name }));
}

export async function runAutomationPreset(
  id: string,
  input: { areaId?: string } = {}
): Promise<{ applied: boolean; reason?: string; lights?: string[] }> {
  if (id === 'theater_mode') {
    if (!input.areaId) return { applied: false, reason: 'area_required' };
    return runTheaterModeForArea(input.areaId);
  }
  if (id === 'ambient_themed') {
    const { applyThemedAmbientForActiveNowPlaying } = await import('./ambientLighting.js');
    return applyThemedAmbientForActiveNowPlaying();
  }
  if (id === 'relax') return { applied: false, reason: 'use_wizard' };
  return { applied: false, reason: 'unknown' };
}
