/** Links to cards and prefilled lists on Mana Pool. */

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

const MASS_ENTRY = 'https://manapool.com/add-deck';
/** Their page stops putting longer lists in its own address. */
const MAX_URL = 32_000;

/**
 * Mass Entry with a list already filled in, read from the address as URL-safe base64. `exact`
 * keeps to the sets the list names. A list too long for an address gives the empty page.
 *
 * Their cart can't be filled from outside: it lives in the visitor's browser and account.
 */
export function manaPoolListUrl(text, { exact = false } = {}) {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  const deck = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const url = `${MASS_ENTRY}?${exact ? 'samePrintings=1&' : ''}deck=${deck}`;
  return url.length > MAX_URL ? MASS_ENTRY : url;
}

/** Mass Entry lines for cards sent to the optimizer: { name, quantity, foil?, set?, number? }. */
export function manaPoolList(items) {
  return items.map((i) => `${i.quantity ?? 1} ${String(i.name).split(' // ')[0]}${i.set ? ` [${String(i.set).toUpperCase()}]${i.number ? ` ${i.number}` : ''}` : ''}${i.foil ? ' *F*' : ''}`).join('\n');
}

/** The optimizer's result as a Mass Entry link: what was asked for, without cards it left out. */
export function optimizedListUrl(items, unmatched = []) {
  const skip = new Set(unmatched);
  const list = items.filter((i) => !skip.has(i.name));
  return manaPoolListUrl(manaPoolList(list), { exact: list.some((i) => i.set) });
}
