/** Links to cards on Mana Pool. */

/** "Lim-Dûl's Vault" → "lim-duls-vault", as Mana Pool writes names in its addresses. */
function slug(name) {
  return String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/**
 * The page of a printing, or of the card when no printing is given. For a printing Mana Pool
 * doesn't list, it goes to the card's page by itself.
 */
export function manaPoolUrl(name, setCode, collectorNumber) {
  const printing = setCode && collectorNumber
    ? `${encodeURIComponent(String(setCode).toLowerCase())}/${encodeURIComponent(collectorNumber)}/` : '';
  return `https://manapool.com/card/${printing}${slug(name)}`;
}
