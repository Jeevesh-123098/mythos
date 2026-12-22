// Themes, accent colours and fonts offered in Settings. CSS for each lives in css/mythos.css (themes, accents) and css/fonts.css.
export const THEMES = [
  { key: 'parchment', label: 'Parchment', mode: 'light', swatch: ['#E9D9B8', '#F1E5C9', '#A77B3B', '#342719'] },
  { key: 'vellum', label: 'Vellum', mode: 'light', swatch: ['#F7F6F2', '#FFFFFF', '#2F5D8A', '#23262B'] },
  { key: 'sepia', label: 'Sepia', mode: 'light', swatch: ['#E9DCC3', '#F0E4CC', '#8A4B2A', '#3B2A1A'] },
  { key: 'plain', label: 'Plain paper (high contrast)', mode: 'light', swatch: ['#FFFFFF', '#F6F6F6', '#0B57D0', '#111111'] },
  { key: 'night', label: 'Night ink', mode: 'dark', swatch: ['#221B14', '#2A2118', '#D2A45A', '#EADFC8'] },
  { key: 'slate', label: 'Slate', mode: 'dark', swatch: ['#1E2124', '#25292D', '#7FA6C9', '#E4E6E8'] },
  { key: 'midnight', label: 'Midnight', mode: 'dark', swatch: ['#0F1620', '#17202D', '#C9A24B', '#DCE3EC'] },
  { key: 'hearth', label: 'Hearth', mode: 'dark', swatch: ['#211B18', '#2C2420', '#D2734A', '#EADFD3'] },
];
export const themeInfo = (key) => THEMES.find((t) => t.key === key) || THEMES[0];

export const ACCENTS = [
  ['theme', 'Theme default'], ['brass', 'Gold'], ['forest', 'Forest green'], ['burgundy', 'Burgundy'],
  ['indigo', 'Indigo'], ['teal', 'Teal'], ['plum', 'Plum'], ['rust', 'Rust'],
];

const SANS = "'Segoe UI', system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif";
const TIMES = "'Times New Roman', Tinos, 'Liberation Serif', Times, serif";
export const FONTS = {
  lora: ['Lora', `'Lora', Georgia, ${TIMES}`],
  crimson: ['Crimson Text', `'Crimson Text', Georgia, ${TIMES}`],
  cardo: ['Cardo', `'Cardo', 'Palatino Linotype', Georgia, ${TIMES}`],
  gelasio: ['Gelasio (Georgia-style)', `'Gelasio', Georgia, ${TIMES}`],
  times: ['Times New Roman', TIMES],
  sourcesans: ['Source Sans 3', `'Source Sans 3', ${SANS}`],
  dmsans: ['DM Sans', `'DM Sans', ${SANS}`],
  system: ['System default', SANS],
};
export const BODY_FONTS = ['lora', 'crimson', 'cardo', 'gelasio', 'times', 'sourcesans', 'system'];
export const HEADING_FONTS = ['cardo', 'crimson', 'lora', 'gelasio', 'times', 'sourcesans'];
export const UI_FONTS = ['sourcesans', 'dmsans', 'system'];
export const SPACING = [['compact', 'Compact (1.45)', 1.45], ['normal', 'Normal (1.7)', 1.7], ['relaxed', 'Relaxed (1.95)', 1.95]];

/** Applies theme, accent, fonts and spacing from the settings object to the document. */
export function applyAppearance(s, root = document.documentElement) {
  const t = themeInfo(s.theme);
  root.dataset.theme = t.key; root.dataset.mode = t.mode;
  const accent = !s.accent || s.accent === 'gold' ? 'theme' : s.accent; // "gold" was the old default, which meant the theme's own colour
  if (accent === 'theme') delete root.dataset.accent; else root.dataset.accent = accent;
  const pick = (key, list, fallback) => FONTS[list.includes(key) ? key : fallback][1];
  root.style.setProperty('--font-body', pick(s.uiFont, UI_FONTS, 'sourcesans'));
  root.style.setProperty('--font-editor', pick(s.editorFont, BODY_FONTS, 'lora'));
  root.style.setProperty('--font-display', s.headingFont === 'body' ? pick(s.editorFont, BODY_FONTS, 'lora') : pick(s.headingFont, HEADING_FONTS, 'cardo'));
  root.style.setProperty('--leading', String((SPACING.find((x) => x[0] === s.lineSpacing) || SPACING[1])[2]));
}
