/**
 * The life counter's icons (shared/icons/table, also used by the Android app), inlined so they
 * take currentColor and work offline. icon('poison') → '<svg class="lc-ico" …>'.
 */
const files = import.meta.glob('../../../shared/icons/table/*.svg', { query: '?raw', import: 'default', eager: true });

const ICONS = Object.fromEntries(Object.entries(files).map(([path, svg]) => [
  path.split('/').pop().replace('.svg', ''),
  // Size comes from CSS; hidden from screen readers (buttons carry their own labels)
  svg.trim().replace('<svg ', '<svg aria-hidden="true" focusable="false" ').replace(/ width="24" height="24"/, ''),
]));

export function icon(name, cls = '') {
  const svg = ICONS[name];
  if (!svg) return '';
  return svg.replace('<svg ', `<svg class="lc-ico${cls ? ` ${cls}` : ''}" `);
}
