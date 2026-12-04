// Review Design System Tokens — Single Source of Truth (Mobile: iPad / Android Pad / Phone)

export const colors = {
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
} as const;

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
  xl: 24,
  pill: 999,
} as const;

export type SubjectColorKey = 'chinese' | 'poem' | 'english' | 'extra';

export function getSubjectPalette(key: string): { fg: string; bg: string } {
  switch (key) {
    case 'chinese':
      return { fg: colors.subjectChinese, bg: colors.subjectChineseBg };
    case 'poem':
      return { fg: colors.subjectPoem, bg: colors.subjectPoemBg };
    case 'english':
      return { fg: colors.subjectEnglish, bg: colors.subjectEnglishBg };
    default:
      return { fg: colors.subjectExtra, bg: colors.subjectExtraBg };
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
