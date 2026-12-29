export const SIDEBAR_MIN_WIDTH = 192;
export const SIDEBAR_DEFAULT_WIDTH = 385;
export const SIDEBAR_MAX_WIDTH = 460;

export interface SimSettings {
  speed: number;
  historyAwarenessScale: number;
  autoFastForwardOnFold: boolean;
  autoNextHand: boolean;
  autoNextHandDelayMs: number;
  autoPlayHero: boolean;
  debugMode: boolean;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
}

export const DEFAULT_SIM_SETTINGS: SimSettings = {
  speed: 800,
  historyAwarenessScale: 1.0,
  autoFastForwardOnFold: false,
  autoNextHand: false,
  autoNextHandDelayMs: 2000,
  autoPlayHero: false,
  debugMode: false,
  sidebarCollapsed: false,
  sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
};

const STORAGE_KEY = 'limit_poker_sim_settings_v1';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function snapToStep(v: number, step: number): number {
  return Math.round(v / step) * step;
}

/**
 * Validates and normalizes untrusted settings data (e.g., from localStorage)
 * against strict type and range allow-lists.
 */
export function sanitizeSimSettings(raw: unknown): SimSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_SIM_SETTINGS };
  }

  const obj = raw as Record<string, unknown>;

  const speed =
    typeof obj.speed === 'number' && Number.isFinite(obj.speed)
      ? snapToStep(clamp(obj.speed, 50, 2000), 50)
      : DEFAULT_SIM_SETTINGS.speed;

  const historyAwarenessScale =
    typeof obj.historyAwarenessScale === 'number' && Number.isFinite(obj.historyAwarenessScale)
      ? Math.round(snapToStep(clamp(obj.historyAwarenessScale, 0, 1.5), 0.25) * 100) / 100
      : DEFAULT_SIM_SETTINGS.historyAwarenessScale;

  const autoNextHandDelayMs =
    typeof obj.autoNextHandDelayMs === 'number' && Number.isFinite(obj.autoNextHandDelayMs)
      ? snapToStep(clamp(obj.autoNextHandDelayMs, 500, 5000), 500)
      : DEFAULT_SIM_SETTINGS.autoNextHandDelayMs;

  const sidebarWidth =
    typeof obj.sidebarWidth === 'number' && Number.isFinite(obj.sidebarWidth)
      ? Math.round(clamp(obj.sidebarWidth, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH))
      : DEFAULT_SIM_SETTINGS.sidebarWidth;

  return {
    speed,
    historyAwarenessScale,
    autoFastForwardOnFold:
      typeof obj.autoFastForwardOnFold === 'boolean'
        ? obj.autoFastForwardOnFold
        : DEFAULT_SIM_SETTINGS.autoFastForwardOnFold,
    autoNextHand:
      typeof obj.autoNextHand === 'boolean'
        ? obj.autoNextHand
        : DEFAULT_SIM_SETTINGS.autoNextHand,
    autoNextHandDelayMs,
    autoPlayHero:
      typeof obj.autoPlayHero === 'boolean'
        ? obj.autoPlayHero
        : DEFAULT_SIM_SETTINGS.autoPlayHero,
    debugMode:
      typeof obj.debugMode === 'boolean'
        ? obj.debugMode
        : DEFAULT_SIM_SETTINGS.debugMode,
    sidebarCollapsed:
      typeof obj.sidebarCollapsed === 'boolean'
        ? obj.sidebarCollapsed
        : DEFAULT_SIM_SETTINGS.sidebarCollapsed,
    sidebarWidth,
  };
}

export function loadSimSettings(): SimSettings {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { ...DEFAULT_SIM_SETTINGS };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SIM_SETTINGS };
    const parsed: unknown = JSON.parse(raw);
    return sanitizeSimSettings(parsed);
  } catch {
    return { ...DEFAULT_SIM_SETTINGS };
  }
}

export function saveSimSettings(settings: SimSettings): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const safe = sanitizeSimSettings(settings);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(safe));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}
