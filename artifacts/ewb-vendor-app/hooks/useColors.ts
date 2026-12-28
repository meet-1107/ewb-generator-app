import colors from '@/constants/colors';
import { useScheme } from '@/state/theme';

/**
 * Returns the design tokens for the current color scheme. The Account screen
 * can override the system appearance (state/theme), which flows through
 * `useScheme` here.
 */
export function useColors() {
  const scheme = useScheme();
  const palette = scheme === 'dark' ? colors.dark : colors.light;
  return { ...palette, radius: colors.radius, isDark: scheme === 'dark' };
}
