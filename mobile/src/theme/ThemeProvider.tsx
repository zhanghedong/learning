import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { getThemeColors, type ThemeColors, type ThemeMode } from './tokens';

interface ThemeContextValue {
  themeMode: ThemeMode;
  theme: ThemeColors;
  setThemeMode: React.Dispatch<React.SetStateAction<ThemeMode>>;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [themeMode, setThemeMode] = useState<ThemeMode>('light');
  const toggleTheme = useCallback(() => {
    setThemeMode((m) => (m === 'light' ? 'dark' : 'light'));
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({
      themeMode,
      theme: getThemeColors(themeMode),
      setThemeMode,
      toggleTheme,
    }),
    [themeMode, toggleTheme]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used within ThemeProvider');
  }
  return ctx;
}
