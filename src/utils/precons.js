/**
 * Helpers for the Westly/CommanderPrecons GitHub repository:
 *   https://github.com/Westly/CommanderPrecons
 *
 * Pure functions only — network fetching and caching live in src/services/preconService.js.
 */

export const PRECON_REPO = 'Westly/CommanderPrecons';
export const PRECON_BRANCH = 'main';
export const PRECON_DIR = 'precon_json';
export const PRECON_REPO_URL = `https://github.com/${PRECON_REPO}`;
export const PRECON_LIST_URL = `https://api.github.com/repos/${PRECON_REPO}/contents/${PRECON_DIR}`;

const SAFE_FILENAME_RE = /^[^/\\]+\.json$/i;

function collapseSpaces(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

/**
 * Turn a filename from precon_json/ into a display name and set label.
 * Examples:
 *   "Abzan Armor (Tarkir Dragonstorm Commander Precon Decklist).json"
 *     -> { file, name: "Abzan Armor", set: "Tarkir Dragonstorm Commander", label: "Abzan Armor (Tarkir Dragonstorm Commander)" }
 *   "Multiverse Reforged (Reality Fracture Commander Decklist).json"
 *     -> { file, name: "Multiverse Reforged", set: "Reality Fracture Commander", label: "Multiverse Reforged (Reality Fracture Commander)" }
 */
export function parsePreconFilename(fileName) {
  const file = String(fileName || '');
  const base = file.replace(/\.json$/i, '');
  const match = base.match(/^(.*?)\s*\(([^()]+)\)\s*$/);
  if (!match) {
    const name = collapseSpaces(base);
    return { file, name, set: '', label: name };
  }
  const name = collapseSpaces(match[1]);
  const set = collapseSpaces(match[2].replace(/\s*(?:Precon\s+)?Decklist$/i, ''));
  return {
    file,
    name,
    set,
    label: set ? `${name} (${set})` : name,
  };
}

/**
 * Filter and normalize the JSON array returned by GitHub's /contents/precon_json endpoint.
 * Returns { precons, sets } sorted alphabetically.
 */
export function parsePreconCatalog(entries) {
  if (!Array.isArray(entries)) return { precons: [], sets: [] };

  const precons = entries
    .filter((entry) => entry && entry.type === 'file' && typeof entry.name === 'string' && SAFE_FILENAME_RE.test(entry.name) && !entry.name.includes('..'))
    .map((entry) => ({
      ...parsePreconFilename(entry.name),
      sha: entry.sha || null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.set.localeCompare(b.set));

  const sets = [...new Set(precons.map((p) => p.set).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));

  return { precons, sets };
}

/** Build the raw.githubusercontent.com URL for a validated precon filename. */
export function preconRawUrl(fileName) {
  const file = String(fileName || '');
  if (!SAFE_FILENAME_RE.test(file) || file.includes('..')) {
    throw new Error('Invalid precon file name');
  }
  return `https://raw.githubusercontent.com/${PRECON_REPO}/${PRECON_BRANCH}/${PRECON_DIR}/${encodeURIComponent(file)}`;
}

/** Build the GitHub web blob URL for a validated precon filename. */
export function preconHtmlUrl(fileName) {
  const file = String(fileName || '');
  if (!SAFE_FILENAME_RE.test(file) || file.includes('..')) return PRECON_REPO_URL;
  return `${PRECON_REPO_URL}/blob/${PRECON_BRANCH}/${PRECON_DIR}/${encodeURIComponent(file)}`;
}

function formatCardLine(card) {
  const parts = [`${card.quantity || 1} ${card.name}`];
  if (card.setCode) {
    parts.push(`(${String(card.setCode).toUpperCase()})`);
    if (card.collectorNumber) parts.push(String(card.collectorNumber));
  }
  if (card.isFoil) parts.push('*F*');
  return parts.join(' ');
}

/**
 * Format a parsed card list into Moxfield-style text that importService.parseDeckList
 * reads back with boards, commanders, set codes, collector numbers and foil markers intact.
 */
export function formatDeckAsText(cards) {
  const sections = [
    ['Commander', []],
    ['Deck', []],
    ['Sideboard', []],
    ['Maybeboard', []],
  ];
  const bySection = Object.fromEntries(sections);

  for (const card of cards || []) {
    if (!card?.name || !(card.quantity > 0)) continue;
    if (card.isCommander) bySection.Commander.push(card);
    else if (card.boardType === 'sideboard' || card.isSideboard) bySection.Sideboard.push(card);
    else if (card.boardType === 'maybeboard') bySection.Maybeboard.push(card);
    else bySection.Deck.push(card);
  }

  return sections
    .filter(([, list]) => list.length > 0)
    .map(([heading, list]) => {
      const sorted = [...list].sort((a, b) => a.name.localeCompare(b.name));
      return `${heading}\n${sorted.map(formatCardLine).join('\n')}`;
    })
    .join('\n\n');
}
