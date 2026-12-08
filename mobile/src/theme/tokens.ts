// Review Design System Tokens — Single Source of Truth (Mobile: iPad / Android Pad / Phone)
// Palette grounded in Warm Paper & Deep Forest Jade (#2B6149), matching the Review app icon.

export const lightColors = {
  bgPaper: '#F6F3EC',
  bgSurface: '#FFFFFF',
  bgInset: '#FAF8F3',
  bgSubtle: '#EFECE4',
  border: 'rgba(28, 34, 38, 0.08)',
  borderStrong: 'rgba(28, 34, 38, 0.16)',

  textPrimary: '#1C2126',
  textSecondary: '#5F666E',
  textMuted: '#8E959E',

  // Primary brand accent: Deep Forest Jade (aligned with app logo)
  subjectChinese: '#2B6149',
  subjectChineseBg: '#E7F2EC',
  subjectPoem: '#2E6F5E',
  subjectPoemBg: '#E6F3EE',
  subjectEnglish: '#B87426',
  subjectEnglishBg: '#FAF0E2',
  subjectExtra: '#5D548E',
  subjectExtraBg: '#EFEDF8',

  stateGood: '#2B6149',
  stateGoodBg: '#E7F2EC',
  stateGoodBorder: 'rgba(43, 97, 73, 0.22)',
  stateFuzzy: '#C28222',
  stateFuzzyBg: '#FBF2E1',
  stateFuzzyBorder: 'rgba(194, 130, 34, 0.24)',
  stateForgot: '#C44D4D',
  stateForgotBg: '#FCEBEB',
  stateForgotBorder: 'rgba(196, 77, 77, 0.24)',

  accentGold: '#C97F22',
  accentGoldBg: '#FDF2E0',
};

export const darkColors: typeof lightColors = {
  bgPaper: '#14171A',
  bgSurface: '#1E2227',
  bgInset: '#23282F',
  bgSubtle: '#272C33',
  border: 'rgba(255, 255, 255, 0.09)',
  borderStrong: 'rgba(255, 255, 255, 0.18)',

  textPrimary: '#F0EDE6',
  textSecondary: '#9CA3AC',
  textMuted: '#6E7580',

  subjectChinese: '#52B788',
  subjectChineseBg: 'rgba(82, 183, 136, 0.16)',
  subjectPoem: '#58B59B',
  subjectPoemBg: 'rgba(88, 181, 155, 0.16)',
  subjectEnglish: '#E2A354',
  subjectEnglishBg: 'rgba(226, 163, 84, 0.16)',
  subjectExtra: '#A292D1',
  subjectExtraBg: 'rgba(162, 146, 209, 0.16)',

  stateGood: '#52B788',
  stateGoodBg: 'rgba(82, 183, 136, 0.16)',
  stateGoodBorder: 'rgba(82, 183, 136, 0.3)',
  stateFuzzy: '#E2A84B',
  stateFuzzyBg: 'rgba(226, 168, 75, 0.16)',
  stateFuzzyBorder: 'rgba(226, 168, 75, 0.3)',
  stateForgot: '#E07575',
  stateForgotBg: 'rgba(224, 117, 117, 0.16)',
  stateForgotBorder: 'rgba(224, 117, 117, 0.3)',

  accentGold: '#E8A54B',
  accentGoldBg: 'rgba(232, 165, 75, 0.16)',
};

export const colors = lightColors;
export type ThemeMode = 'light' | 'dark';
export type ThemeColors = typeof lightColors;

export function getThemeColors(mode: ThemeMode): ThemeColors {
  return mode === 'dark' ? darkColors : lightColors;
}

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
} as const;

export const radii = {
  sm: 10,
  md: 14,
  lg: 18,
  xl: 20,
  pill: 999,
} as const;

export type SubjectColorKey = 'chinese' | 'poem' | 'english' | 'extra';

export function getSubjectPalette(key: string, palette: ThemeColors = lightColors): { fg: string; bg: string } {
  switch (key) {
    case 'chinese':
      return { fg: palette.subjectChinese, bg: palette.subjectChineseBg };
    case 'poem':
      return { fg: palette.subjectPoem, bg: palette.subjectPoemBg };
    case 'english':
      return { fg: palette.subjectEnglish, bg: palette.subjectEnglishBg };
    default:
      return { fg: palette.subjectExtra, bg: palette.subjectExtraBg };
  }
}

export type LayoutMode = 'pad-landscape' | 'pad-portrait' | 'phone';

/**
 * Responsive breakpoint:
 * - Android 10" Pads in landscape often report 960x600 dp (< 1024), so Rail activates at width >= 850 && width > height.
 */
export function getLayoutMode(width: number, height: number): LayoutMode {
  if (width >= 850 && width > height) return 'pad-landscape';
  if (width >= 680) return 'pad-portrait';
  return 'phone';
}
