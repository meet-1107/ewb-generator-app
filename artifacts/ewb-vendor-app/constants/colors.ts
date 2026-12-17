/**
 * Semantic design tokens for the mobile app. `useColors()` picks the palette
 * for the active appearance (system, or the user's override in Account).
 * Both palettes keep body text and primary buttons at WCAG AA contrast.
 */

const light = {
  text: '#17231c',
  tint: '#175b42',

  background: '#f6f5ef',
  foreground: '#17231c',
  card: '#ffffff',
  cardForeground: '#17231c',
  elevated: '#ffffff',
  /** Inside of input boxes, and the hint text shown in an empty one (dimmer than typed text). */
  field: '#ffffff',
  placeholder: '#848e88',

  primary: '#175b42',
  primaryForeground: '#ffffff',
  secondary: '#e8eee7',
  secondaryForeground: '#1c4635',

  muted: '#eeeee7',
  mutedForeground: '#5f6a63',

  accent: '#e6efdf',
  accentForeground: '#275b39',
  warmAccent: '#e2a04a',
  warmAccentSoft: '#f7ecd8',
  /** Deep green that always carries white text (banners, the play button): the same in light, deeper than primary in dark. */
  brand: '#175b42',
  heroStart: '#164e3a',
  heroEnd: '#103a2d',
  heroText: '#fffdf6',
  heroMuted: '#d2e0d5',
  heroDecoration: 'rgba(247, 236, 216, 0.10)',

  successBackground: '#e5f1e7',
  successForeground: '#27603b',
  warningBackground: '#fff4e8',
  warningForeground: '#8a5713',
  warningBorder: '#eed6b7',
  infoBackground: '#eaf0e5',
  dangerBackground: '#fbeae7',
  dangerForeground: '#9e3328',
  dangerBorder: '#f1c9c2',

  destructive: '#b83f32',
  destructiveForeground: '#ffffff',

  border: '#e3e4db',
  input: '#cfd4ca',
  overlay: 'rgba(14, 22, 18, 0.48)',
  shadow: '#0d1a13',
};

const dark: typeof light = {
  // Near-black with a green tint: cards lift off the page and carry a visible edge, input boxes sit
  // recessed inside them with a 3:1 border, and hint text is clearly dimmer than what was typed.
  text: '#f3f6f2',
  tint: '#5fd3a0',

  background: '#090d0b',
  foreground: '#f3f6f2',
  card: '#18231e',
  cardForeground: '#f3f6f2',
  elevated: '#202d27',
  field: '#0e1512',
  placeholder: '#788a80',

  primary: '#5fd3a0',
  primaryForeground: '#03130b',
  secondary: '#22312a',
  secondaryForeground: '#d8ece0',

  muted: '#1f2a25',
  mutedForeground: '#b4c3ba',

  accent: '#1d3a2d',
  accentForeground: '#a9e6c6',
  warmAccent: '#f0b765',
  warmAccentSoft: '#382b19',
  brand: '#1f6e51',
  heroStart: '#185a45',
  heroEnd: '#0b2a1f',
  heroText: '#fffdf6',
  heroMuted: '#c6d9cc',
  heroDecoration: 'rgba(247, 236, 216, 0.10)',

  successBackground: '#173323',
  successForeground: '#93e0b1',
  warningBackground: '#2f2414',
  warningForeground: '#f5c57a',
  warningBorder: '#55421f',
  infoBackground: '#18291f',
  dangerBackground: '#3a1b17',
  dangerForeground: '#f7b0a6',
  dangerBorder: '#663027',

  destructive: '#ec6b59',
  destructiveForeground: '#1c0806',

  border: '#334339',
  input: '#5a7064',
  overlay: 'rgba(0, 0, 0, 0.66)',
  shadow: '#000000',
};

const colors = {
  light,
  dark,
  radius: 18,
};

export type Palette = typeof light;
export default colors;
