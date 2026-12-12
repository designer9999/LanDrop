import {
  DEFAULT_THEME,
  generateColorTokens,
  type SchemeVariant,
  type ThemeColorTokens,
} from "./m3-color";

const STORAGE_KEY = "landrop-theme";

interface ThemeConfig {
  seedColor: string;
  variant: SchemeVariant;
  isDark: boolean;
  mica: boolean;
  micaOpacity: number;
}

export const DEFAULT_CONFIG: ThemeConfig = { ...DEFAULT_THEME, mica: false, micaOpacity: 70 };

function loadConfig(): ThemeConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const cfg = JSON.parse(raw);
      // Never allow mica in light mode
      if (cfg.mica && !cfg.isDark) cfg.mica = false;
      return cfg;
    }
  } catch {}
  return { ...DEFAULT_CONFIG };
}

function saveConfig(cfg: ThemeConfig) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {}
}

const cached = loadConfig();

class ThemeState {
  seedColor = $state(cached.seedColor);
  variant = $state<SchemeVariant>(cached.variant);
  isDark = $state(cached.isDark);
  mica = $state(cached.mica);
  micaOpacity = $state(cached.micaOpacity ?? DEFAULT_CONFIG.micaOpacity);
  tokens: ThemeColorTokens = $derived(
    generateColorTokens(this.seedColor, this.variant, this.isDark),
  );
  /**
   * The same theme's dark scheme, whatever the app is showing: for a part of
   * the window that is always dark, such as the media viewer.
   */
  darkTokens: ThemeColorTokens = $derived(
    this.isDark ? this.tokens : generateColorTokens(this.seedColor, this.variant, true),
  );

  persist() {
    saveConfig({
      seedColor: this.seedColor,
      variant: this.variant,
      isDark: this.isDark,
      mica: this.mica,
      micaOpacity: this.micaOpacity,
    });
  }
}

let instance: ThemeState | null = null;

export function getThemeState(): ThemeState {
  if (!instance) instance = new ThemeState();
  return instance;
}
