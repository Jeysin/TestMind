import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';

export type ThemeMode = 'light' | 'paper' | 'dark' | 'dark-classic';

const THEME_STORAGE_KEY = 'tm_theme_mode';

export function isDarkMode(mode: ThemeMode): boolean {
  return mode === 'dark' || mode === 'dark-classic';
}

interface ThemeContextValue {
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
  toggle: () => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  mode: 'light',
  setMode: () => undefined,
  toggle: () => undefined,
});

function readInitialMode(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (
      stored === 'dark' ||
      stored === 'paper' ||
      stored === 'light' ||
      stored === 'dark-classic'
    ) {
      return stored;
    }
  } catch {
    // ignore storage errors
  }
  return 'light';
}

export function ThemeModeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(readInitialMode);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.setAttribute('data-theme', mode);
    document.documentElement.style.colorScheme = isDarkMode(mode) ? 'dark' : 'light';
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, mode);
    } catch {
      // ignore storage errors
    }
  }, [mode]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      mode,
      setMode: setModeState,
      // 左下角快捷切换只在浅色与深色模式之间切换，其余主题仅可在设置中主动选择
      toggle: () => setModeState((prev) => (isDarkMode(prev) ? 'light' : 'dark')),
    }),
    [mode],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useThemeMode(): ThemeContextValue {
  return useContext(ThemeContext);
}
