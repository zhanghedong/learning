// Review Design System Tokens — Single Source of Truth (Mobile: iPad / Android Pad / Phone)

export const lightColors = {
  bgPaper: '#F7F4ED',
  bgSurface: '#FFFFFF',
  bgSubtle: '#F0ECE2',
  border: '#E6E0D3',
  borderStrong: '#D5CEC0',

  textPrimary: '#23262B',
  textSecondary: '#686E77',
  textMuted: '#9398A1',

  subjectChinese: '#3D6B99',
  subjectChineseBg: '#EAF1F8',
  subjectPoem: '#3F7D68',
  subjectPoemBg: '#E8F4EF',
  subjectEnglish: '#B87B32',
  subjectEnglishBg: '#F9F0E3',
  subjectExtra: '#6D5B97',
  subjectExtraBg: '#F1EDF8',

  stateGood: '#3A8F6B',
  stateGoodBg: '#E7F5EE',
  stateGoodBorder: 'rgba(58, 143, 107, 0.25)',
  stateFuzzy: '#C78D28',
  stateFuzzyBg: '#FBF2E1',
  stateFuzzyBorder: 'rgba(199, 141, 40, 0.25)',
  stateForgot: '#C95B5B',
  stateForgotBg: '#FBEAEA',
  stateForgotBorder: 'rgba(201, 91, 91, 0.25)',

  accentGold: '#D98A2B',
  accentGoldBg: '#FDF3E2',
};

export const darkColors: typeof lightColors = {
  bgPaper: '#17191C',
  bgSurface: '#22252A',
  bgSubtle: '#2A2E35',
  border: '#32363E',
  borderStrong: '#434852',

  textPrimary: '#ECEAE4',
  textSecondary: '#9BA1AA',
  textMuted: '#707680',

  subjectChinese: '#6BA3DA',
  subjectChineseBg: '#1F2D3B',
  subjectPoem: '#5FB396',
  subjectPoemBg: '#1D302A',
  subjectEnglish: '#E0A354',
  subjectEnglishBg: '#33291C',
  subjectExtra: '#A38FD1',
  subjectExtraBg: '#2A2438',

  stateGood: '#52B58A',
  stateGoodBg: '#1C3128',
  stateGoodBorder: 'rgba(82, 181, 138, 0.3)',
  stateFuzzy: '#E3A946',
  stateFuzzyBg: '#332A1B',
  stateFuzzyBorder: 'rgba(227, 169, 70, 0.3)',
  stateForgot: '#E07878',
  stateForgotBg: '#362020',
  stateForgotBorder: 'rgba(224, 120, 120, 0.3)',

  accentGold: '#E6A44C',
  accentGoldBg: '#33291B',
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
  sm: 12,
  md: 16,
  lg: 20,
  xl: 26,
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
