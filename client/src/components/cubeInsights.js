/**
 * The cube's Insights view: checks that need no play data. What each color can answer, the roles
 * cards play, how much colored mana each color asks for, archetype support, near-duplicate cards,
 * how the cube has changed (and saved versions), and a comparison with another list.
 *
 * cubeTools owns the view switching; this module draws into #cube-view when Insights is open.
 */
import api from '../services/api.js';
import { showToast, formatMana, confirmDialog } from '../utils/ui.js';
import { COLORS, COLOR_CATEGORIES, GUILDS, analyzeCube, colorCategoryOf, manaValue, cubeCards } from '../utils/cube.js';
import {
  ROLES,
  ANSWER_TARGETS,
  DEMAND_BUCKETS,
  LIMITED_DECK,
  analyzeRoles,
  analyzeManaDemand,
  analyzeArchetypes,
  normalizeArchetypes,
  defaultArchetypes,
  findNearDuplicates,
  analyzeChurn,
  compareCubes,
  nameKey,
  parseTimestamp,
} from '../utils/cubeInsights.js';
import { createSimulation, PLAYABLES_NEEDED, ARCHETYPE_CORE } from '../utils/cubeSim.js';
import { DEFAULT_CUBE_SETTINGS } from '../../../shared/formats.js';

let host = null;
let tab = readPref('cubeInsightsTab', 'answers');
let drill = null; // key of the count whose cards are listed
const drillCards = new Map(); // key -> { title, cards, note? }
let dupStrictness = readPref('cubeDupStrictness', '0.6');
let dupLands = false;
let archetypeDraft = null; // archetypes being edited, before saving
let churnSince = '';
let compare = { source: '', text: '', result: null, missing: [], label: '', loading: false };
const history = { deckId: null, signature: null, changes: null, versions: null, loading: false };
let simRuns = readPref('cubeSimRuns', '200');
const simulation = { running: null, result: null, signature: null, deckId: null };

const TABS = [
  ['answers', 'Roles & answers', 'ph-shield-check'],
  ['mana', 'Mana demand', 'ph-drop'],
  ['archetypes', 'Archetypes', 'ph-compass'],
  ['duplicates', 'Near-duplicates', 'ph-copy'],
  ['simulate', 'Simulated drafts', 'ph-users-three'],
  ['changes', 'Changes & versions', 'ph-clock-counter-clockwise'],
  ['compare', 'Compare', 'ph-arrows-left-right'],
];

const CATEGORY_LABEL = Object.fromEntries(COLOR_CATEGORIES.map((c) => [c.id, c.label]));
const CATEGORY_SYMBOL = { W: '{W}', U: '{U}', B: '{B}', R: '{R}', G: '{G}', C: '{C}' };

function readPref(key, fallback) {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}
function writePref(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Only a convenience
  }
}

function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const qtySum = (cards) => cards.reduce((s, c) => s + (c.quantity ?? 1), 0);
const pct = (x) => `${Math.round(x * 100)}%`;
const container = () => document.getElementById('cube-view');
const deck = () => host?.getDeck();

function categoryIcon(id) {
  if (CATEGORY_SYMBOL[id]) return formatMana(CATEGORY_SYMBOL[id]);
  if (id === 'M') return '<i class="ph ph-circles-three" aria-hidden="true"></i>';
  if (id === 'H') return '<i class="ph ph-circle-half" aria-hidden="true"></i>';
  return '<i class="ph ph-mountains" aria-hidden="true"></i>';
}

const pairSymbols = (colors) => formatMana(colors.split('').map((c) => `{${c}}`).join(''));

function bar(value, max, label) {
  const w = max ? Math.max(value ? 2 : 0, Math.round((value / max) * 100)) : 0;
  return `<span class="an-bar" title="${escapeHtml(label)}"><span style="width:${w}%"></span></span>`;
}

const heatLevel = (value, max) => (!value ? 0 : Math.min(5, Math.ceil((value / (max || 1)) * 5)));

/** A count that lists its cards when clicked. */
function drillCell(key, count, cards, title, { max = 0, extra = '', heat = true, cls = '' } = {}) {
  drillCards.set(key, { title, cards });
  const level = heat ? heatLevel(count, max) : '';
  const open = drill === key;
  const content = `${count || (heat ? '' : '0')}${extra}`;
  return `<td class="${heat ? 'an-heat ' : 'num '}${cls}" ${heat ? `data-level="${level}"` : ''}>${count ? `<button type="button" class="ins-drill${open ? ' open' : ''}" data-ins-drill="${escapeHtml(key)}" aria-expanded="${open}" title="Show the cards">${content}</button>` : content}</td>`;
}

/** One card, with a hover preview. Cards in this cube open the card editor (tags, category). */
function cardChip(card, extra = '') {
  const inDeck = card.deck_card_id != null;
  const attrs = `data-image="${escapeHtml(card.image_url || '')}" title="${escapeHtml(card.type_line || card.name)}"`;
  const body = `<span class="ins-chip-name">${(card.quantity ?? 1) > 1 ? `${card.quantity}× ` : ''}${escapeHtml(card.name)}</span><span class="ins-chip-cost">${formatMana(String(card.mana_cost || '').split(' // ')[0])}</span>${extra}`;
  return inDeck
    ? `<button type="button" class="pt-pool-card ins-chip" data-ins-edit="${card.deck_card_id}" ${attrs}>${body}</button>`
    : `<span class="pt-pool-card ins-chip" ${attrs}>${body}</span>`;
}

function chipList(cards, extraFor = () => '') {
  const sorted = [...cards].sort((a, b) => manaValue(a) - manaValue(b) || a.name.localeCompare(b.name));
  return `<div class="ins-chips">${sorted.map((c) => cardChip(c, extraFor(c))).join('')}</div>`;
}

/** The open drill-down's card list, placed under whichever section it belongs to. */
function drillPanel(prefix) {
  if (!drill || !drill.startsWith(prefix) || !drillCards.has(drill)) return '';
  const { title, cards } = drillCards.get(drill);
  return `<div class="ins-drill-panel" role="region" aria-label="${escapeHtml(title)}">
    <div class="ins-drill-head"><strong>${escapeHtml(title)}</strong> <span class="muted">${qtySum(cards)}</span>
      <button type="button" class="btn btn-ghost btn-sm" data-ins-drill-close aria-label="Close"><i class="ph ph-x"></i></button></div>
    ${chipList(cards)}
  </div>`;
}

// ---- Setup ----------------------------------------------------------------------------------

/**
 * hooks: getDeck, getDeckId, saveSettings(settings), editCard(anchor, deckCardId), setView(view)
 */
export function setupCubeInsights(hooks) {
  host = hooks;
  const el = container();
  el.addEventListener('click', onClick);
  el.addEventListener('change', onChange);
  el.addEventListener('input', (e) => {
    if (e.target.matches('[data-ins-compare-text]')) compare.text = e.target.value;
    if (e.target.matches('[data-ins-arch-name]') && archetypeDraft) {
      archetypeDraft[Number(e.target.dataset.insArchName)].name = e.target.value;
    }
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-ins-version-name]')) {
      e.preventDefault();
      saveVersion();
    }
  });
}

let openDeckId = null;

/** A different deck was opened: forget what belonged to the last one. */
export function resetCubeInsights() {
  const id = deck()?.id ?? null;
  if (id === openDeckId) return;
  openDeckId = id;
  drill = null;
  archetypeDraft = null;
  churnSince = '';
  compare = { source: '', text: '', result: null, missing: [], label: '', loading: false };
  history.deckId = null;
  simulation.running = null;
  simulation.result = null;
}

export function renderCubeInsights() {
  const el = container();
  const cards = deck()?.cards || [];
  drillCards.clear();
  const tabs = `<div class="pt-tabs ins-tabs" role="tablist">${TABS.map(([id, label, icon]) => `<button type="button" class="pt-tab${tab === id ? ' active' : ''}" data-ins-tab="${id}" role="tab" aria-selected="${tab === id}"><i class="ph ${icon}"></i> ${label}</button>`).join('')}</div>`;
  if (!qtySum(cubeCards(cards)) && !['changes', 'compare'].includes(tab)) {
    el.innerHTML = `${tabs}<div class="grid-message"><i class="ph ph-magnifying-glass"></i><h3>Nothing to check yet</h3><p>Add cards to the cube to see what it can do.</p></div>`;
    return;
  }
  let body = '';
  if (tab === 'answers') body = renderAnswers(cards);
  else if (tab === 'mana') body = renderMana(cards);
  else if (tab === 'archetypes') body = renderArchetypes(cards);
  else if (tab === 'duplicates') body = renderDuplicates(cards);
  else if (tab === 'simulate') body = renderSimulation(cards);
  else if (tab === 'changes') body = renderChanges(cards);
  else body = renderCompare(cards);
  // Keep the scroll position and focus across redraws (the editor saves cause them)
  const focused = document.activeElement && el.contains(document.activeElement) ? document.activeElement : null;
  const focusKey = focused?.getAttribute('data-ins-focus');
  el.innerHTML = `<div class="ins">${tabs}${body}</div>`;
  if (focusKey) el.querySelector(`[data-ins-focus="${focusKey}"]`)?.focus();
}

// ---- Roles & answers ------------------------------------------------------------------------

function renderAnswers(cards) {
  const r = analyzeRoles(cards);

  const maxAnswer = Math.max(1, ...ANSWER_TARGETS.flatMap((t) => COLORS.map((c) => r.answers[t.id][c].count)));
  const answerRows = [...COLORS, 'C'].map((c) => {
    const cells = ANSWER_TARGETS.map((t) => {
      const cell = c === 'C' ? r.answerColorless[t.id] : r.answers[t.id][c];
      const instant = cell.instant ? `<small class="ins-instant" title="${cell.instant} at instant speed">${cell.instant}⚡</small>` : '';
      const gap = c !== 'C' && !cell.count && ['creature', 'artifact', 'enchantment'].includes(t.id);
      return drillCell(`ans:${c}:${t.id}`, cell.count, cell.cards, `${CATEGORY_LABEL[c]} answers to ${t.label.toLowerCase()}`, { max: maxAnswer, extra: instant, cls: gap ? 'ins-gap' : '' });
    }).join('');
    return `<tr><th scope="row">${categoryIcon(c)} ${CATEGORY_LABEL[c]}</th>${cells}</tr>`;
  }).join('');

  const maxThreat = Math.max(1, ...COLORS.map((c) => Math.max(r.perColor[c].threats, r.perColor[c].answers)));
  const balanceRows = COLORS.map((c) => {
    const p = r.perColor[c];
    return `<tr><th scope="row">${categoryIcon(c)} ${CATEGORY_LABEL[c]}</th>
      <td class="num">${p.cards}</td>
      <td class="num">${p.threats}</td><td class="an-bar-cell">${bar(p.threats, maxThreat, `${p.threats} threats`)}</td>
      <td class="num">${p.answers}</td><td class="an-bar-cell ins-bar-answer">${bar(p.answers, maxThreat, `${p.answers} answers`)}</td></tr>`;
  }).join('');

  const roleCols = COLOR_CATEGORIES.map((c) => c.id);
  const roleRows = ROLES.map((role) => {
    const row = r.roles[role.id];
    const max = Math.max(1, ...roleCols.map((c) => row[c].count));
    const total = roleCols.reduce((s, c) => s + row[c].count, 0);
    return `<tr><th scope="row" title="${escapeHtml(role.note)}">${role.label}</th>${roleCols.map((c) => drillCell(`role:${role.id}:${c}`, row[c].count, row[c].cards, `${role.label}: ${CATEGORY_LABEL[c]}`, { max })).join('')}<td class="num">${total}</td></tr>`;
  }).join('');

  return `
    <p class="an-note ins-lede">Read from each card's rules text. It will miss some cards and misread a few: tag a card with a role's name (<code>removal</code>, <code>card advantage</code>) to add it, or <code>not:removal</code> to take it away. Click any count to see the cards and edit them.</p>
    <div class="an-grid">
      <section class="an-section an-wide">
        <h3>Answer coverage</h3>
        <p class="an-note">What each color can deal with. Gold cards count for each of their colors. ⚡ marks how many work at instant speed. Empty creature, artifact or enchantment cells are highlighted: that color has no way to answer it.</p>
        <table class="an-table an-heat-table ins-answer-table">
          <thead><tr><th></th>${ANSWER_TARGETS.map((t) => `<th class="num">${t.label}</th>`).join('')}</tr></thead>
          <tbody>${answerRows}</tbody>
        </table>
        ${drillPanel('ans:')}
      </section>
      <section class="an-section an-wide">
        <h3>Threats and answers per color</h3>
        <p class="an-note">Threats are creatures, planeswalkers, vehicles, creature lands and cards that win the game. Answers are removal, sweepers, counterspells, discard and graveyard hate. Gold cards count for each color.</p>
        <table class="an-table"><thead><tr><th></th><th class="num">Cards</th><th class="num">Threats</th><th></th><th class="num">Answers</th><th></th></tr></thead><tbody>${balanceRows}</tbody></table>
      </section>
      <section class="an-section an-wide">
        <h3>Roles by color</h3>
        <table class="an-table an-heat-table ins-role-table">
          <thead><tr><th></th>${roleCols.map((c) => `<th class="num" title="${CATEGORY_LABEL[c]}">${categoryIcon(c)}</th>`).join('')}<th class="num">All</th></tr></thead>
          <tbody>${roleRows}</tbody>
        </table>
        ${drillPanel('role:')}
      </section>
    </div>`;
}

// ---- Mana demand ----------------------------------------------------------------------------

function renderMana(cards) {
  const d = analyzeManaDemand(cards);
  const shape = analyzeCube(cards);

  const maxCards = Math.max(1, ...COLORS.map((c) => d.colors[c].cards));
  const rows = COLORS.map((c) => {
    const e = d.colors[c];
    const segs = DEMAND_BUCKETS.map((b) => {
      const n = e.buckets[b.id].count;
      return n ? `<span class="ins-seg" data-bucket="${b.id}" style="flex:${n}" title="${b.label}: ${n}"></span>` : '';
    }).join('');
    return `<tr><th scope="row">${categoryIcon(c)} ${CATEGORY_LABEL[c]}</th>
      <td class="num">${e.cards}</td>
      <td class="ins-stack-cell"><span class="ins-stack" style="width:${Math.round((e.cards / maxCards) * 100)}%">${segs}</span></td>
      ${DEMAND_BUCKETS.map((b) => drillCell(`mana:${c}:${b.id}`, e.buckets[b.id].count, e.buckets[b.id].cards.map((x) => x.card), `${CATEGORY_LABEL[c]}: ${b.label.toLowerCase()} (${b.note.split(':')[0]})`, { heat: false })).join('')}
      <td class="num">${e.cards ? e.avgSources.toFixed(1) : '–'}</td>
      <td class="num">${e.cards ? pct(e.splashable) : '–'}</td></tr>`;
  }).join('');

  const pairRows = GUILDS.map((g) => {
    const p = d.pairs[g.id];
    const fixing = Math.round(shape.guilds[g.id].fixing * 10) / 10;
    const hardCards = p.hard.map((h) => h.card);
    const warn = p.hard.length && fixing < p.hard.length ? '<span class="an-diff" data-dir="under">Short on fixing</span>' : '';
    return `<tr><th scope="row">${pairSymbols(g.id)} ${g.name}</th>
      <td class="num">${p.gold}</td>
      ${drillCell(`pair:${g.id}`, p.hard.length, hardCards, `${g.name}: gold cards that want more than ${LIMITED_DECK.lands} sources between the two colors`, { heat: false })}
      <td class="num">${fixing}</td>
      <td>${warn}</td></tr>`;
  }).join('');

  return `
    <p class="an-note ins-lede">How many sources of a color each card wants to be cast on curve 90% of the time in a ${LIMITED_DECK.deckSize}-card deck with ${LIMITED_DECK.lands} lands, worked out with Frank Karsten's method (the same math as the deck builder's mana check). Hybrid and Phyrexian symbols need no particular source, so they're left out.</p>
    <div class="an-grid">
      <section class="an-section an-wide">
        <h3>How committed each color makes you</h3>
        <p class="an-note">${DEMAND_BUCKETS.map((b) => `<span class="ins-key" data-bucket="${b.id}"></span>${escapeHtml(b.note)}`).join(' · ')}. A color full of heavy cards is hard to pair; one with many splashable cards spreads into every deck.</p>
        <table class="an-table ins-mana-table">
          <thead><tr><th></th><th class="num">Cards</th><th></th>${DEMAND_BUCKETS.map((b) => `<th class="num">${b.label}</th>`).join('')}<th class="num" title="Average sources wanted">Avg sources</th><th class="num">Splashable</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        ${drillPanel('mana:')}
      </section>
      <section class="an-section an-wide">
        <h3>Hard-to-cast gold cards</h3>
        <p class="an-note">Gold cards whose two colors together want more than ${LIMITED_DECK.lands} sources (like {W}{U}{U} on turn three) can't be cast on curve from basics alone. Flagged when a pair has more of them than fixing lands that make both colors.</p>
        <table class="an-table"><thead><tr><th></th><th class="num">Gold cards</th><th class="num">Hard to cast</th><th class="num">Fixing</th><th></th></tr></thead><tbody>${pairRows}</tbody></table>
        ${drillPanel('pair:')}
      </section>
    </div>`;
}

// ---- Archetypes -----------------------------------------------------------------------------

function savedArchetypes() {
  return normalizeArchetypes(deck()?.settings?.archetypes);
}

function renderArchetypeEditor() {
  const list = archetypeDraft;
  return `<section class="an-section an-wide ins-arch-editor">
    <h3>Edit archetypes</h3>
    <p class="an-note">Name each archetype and pick its colors. Cards join an archetype when you tag them with its name.</p>
    <div class="ins-arch-rows">${list.map((a, i) => `<div class="ins-arch-row">
        <input type="text" value="${escapeHtml(a.name)}" maxlength="40" data-ins-arch-name="${i}" data-ins-focus="arch-${i}" aria-label="Archetype name" placeholder="Name, e.g. Reanimator">
        <span class="ins-arch-colors" role="group" aria-label="Colors">${COLORS.map((c) => `<button type="button" class="ins-color-toggle" data-ins-arch-color="${i}:${c}" aria-pressed="${a.colors.includes(c)}" title="${CATEGORY_LABEL[c]}">${formatMana(`{${c}}`)}</button>`).join('')}</span>
        <button type="button" class="btn btn-ghost btn-sm danger" data-ins-arch-remove="${i}" aria-label="Remove ${escapeHtml(a.name || 'archetype')}"><i class="ph ph-trash"></i></button>
      </div>`).join('') || '<p class="an-note">No archetypes yet.</p>'}</div>
    <div class="btn-row">
      <button type="button" class="btn btn-ghost btn-sm" data-ins-arch="add"><i class="ph ph-plus"></i> Add archetype</button>
      ${list.length ? '' : '<button type="button" class="btn btn-ghost btn-sm" data-ins-arch="pairs">Start from the ten color pairs</button>'}
      <span class="spacer"></span>
      <button type="button" class="btn btn-ghost btn-sm" data-ins-arch="cancel">Cancel</button>
      <button type="button" class="btn btn-primary btn-sm" data-ins-arch="save">Save archetypes</button>
    </div>
  </section>`;
}

function renderArchetypes(cards) {
  const saved = savedArchetypes();
  if (archetypeDraft) return `<div class="an-grid">${renderArchetypeEditor()}</div>`;
  if (!saved.length) {
    return `<div class="grid-message"><i class="ph ph-compass"></i><h3>No archetypes yet</h3>
      <p>Name the decks your cube is built to support, then tag cards with an archetype's name. This view shows how much each one has, what's off-color, and which gold cards don't point anywhere.</p>
      <div class="btn-row"><button type="button" class="btn btn-primary" data-ins-arch="pairs">Start from the ten color pairs</button><button type="button" class="btn btn-ghost" data-ins-arch="edit">Add my own</button></div></div>`;
  }
  const a = analyzeArchetypes(cards, saved);
  const max = Math.max(1, ...a.archetypes.map((x) => x.count));
  const rows = a.archetypes.map((x, i) => `<tr>
      <th scope="row">${x.colors ? pairSymbols(x.colors) : '<span class="muted">any</span>'} ${escapeHtml(x.name)}</th>
      ${drillCell(`arch:${i}:all`, x.count, x.cards, `${x.name}: tagged cards`, { heat: false })}
      <td class="an-bar-cell">${bar(x.count, max, `${x.count} cards`)}</td>
      ${drillCell(`arch:${i}:off`, x.offColor.length, x.offColor, `${x.name}: tagged cards outside ${x.colors || 'its colors'}`, { heat: false, cls: x.offColor.length ? 'ins-warn-num' : '' })}
      <td class="num">${x.creatures}</td>
      <td class="num">${x.cheap}</td>
      <td class="num">${x.enablers || '–'}</td>
      <td class="num">${x.payoffs || '–'}</td>
      <td class="num muted">${x.colors ? x.removalInColors : '–'}</td>
      <td class="num muted">${x.colors?.length === 2 ? x.goldInColors : '–'}</td>
      <td>${x.thin ? '<span class="an-diff" data-dir="under">Thin</span>' : ''}</td>
    </tr>`).join('');
  return `
    <p class="an-note ins-lede">A card belongs to an archetype when it's tagged with the archetype's name (bulk-tag from the table view: Ctrl/⌘-click cards, then add a tag). Tag cards <code>enabler</code> or <code>payoff</code> as well to see the split.</p>
    <div class="an-grid">
      <section class="an-section an-wide">
        <h3>Support per archetype <button type="button" class="btn btn-ghost btn-sm" data-ins-arch="edit"><i class="ph ph-pencil-simple"></i> Edit archetypes</button></h3>
        <p class="an-note">"Thin" means under 60% of the median archetype's ${a.median} cards. Off-color cards are tagged but sit outside the archetype's colors: fine for splashes, a problem if there are many. Removal and gold columns count every card in the colors, tagged or not.</p>
        <table class="an-table">
          <thead><tr><th></th><th class="num">Tagged</th><th></th><th class="num">Off-color</th><th class="num">Creatures</th><th class="num" title="Mana value 2 or less">≤2 MV</th><th class="num">Enablers</th><th class="num">Payoffs</th><th class="num">Removal in colors</th><th class="num">Gold in pair</th><th></th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        ${drillPanel('arch:')}
      </section>
      <section class="an-section">
        <h3>Gold cards pointing nowhere <span class="muted">${a.untaggedGold.length}</span></h3>
        <p class="an-note">Gold cards are signposts for drafters. These carry no archetype tag. Click one to tag it.</p>
        ${a.untaggedGold.length ? chipList(a.untaggedGold) : '<p class="an-note">Every gold card is tagged with an archetype.</p>'}
      </section>
      <section class="an-section">
        <h3>Gold cards tagged outside their pair <span class="muted">${a.offPair.length}</span></h3>
        <p class="an-note">Tagged with an archetype whose colors don't include all of the card's colors.</p>
        ${a.offPair.length ? chipList(a.offPair) : '<p class="an-note">None.</p>'}
      </section>
    </div>`;
}

// ---- Near-duplicates ------------------------------------------------------------------------

/** Rules text as printed, reminder text dropped, cut short for the duplicate list. */
function cardText(card) {
  const text = String(card.oracle_text || '').replace(/\s*\([^)]*\)/g, '').replace(/\n+/g, ' · ').trim();
  return text.length > 220 ? `${text.slice(0, 219)}…` : text;
}

const STRICTNESS = [['0.75', 'Strict'], ['0.6', 'Close'], ['0.5', 'Loose']];

function renderDuplicates(cards) {
  const groups = findNearDuplicates(cards, { threshold: Number(dupStrictness) || 0.6, includeLands: dupLands });
  const controls = `<div class="cube-table-controls">
      <label>Match <select data-ins-dup-strict>${STRICTNESS.map(([v, l]) => `<option value="${v}" ${dupStrictness === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="checkbox-row"><input type="checkbox" data-ins-dup-lands ${dupLands ? 'checked' : ''}> Include lands</label>
      <span class="muted">${groups.length} group${groups.length === 1 ? '' : 's'}</span>
    </div>`;
  const list = groups.map((g) => `<li class="ins-dup">
      <div class="ins-dup-head"><span class="ins-dup-score" title="How much of the rules text matches">${pct(g.similarity)}</span>
        ${[...new Set(g.cards.map((c) => colorCategoryOf(c)))].map(categoryIcon).join('')}</div>
      <div class="ins-dup-cards">${g.cards.map((c) => `<div class="ins-dup-card">${cardChip(c)}<p>${escapeHtml(cardText(c))}</p></div>`).join('')}</div>
    </li>`).join('');
  return `
    <p class="an-note ins-lede">Cards whose rules text says nearly the same thing once numbers and mana costs are set aside, like Shock and Lightning Bolt, or Duress and Humiliate. Redundancy can be on purpose (more copies of an effect a deck needs) or a sign a slot could do something new. It also shows which of two near-identical cards drafters will rate higher just because one is better known.</p>
    ${controls}
    ${groups.length ? `<ul class="ins-dups">${list}</ul>` : '<div class="grid-message"><i class="ph ph-copy"></i><h3>No near-duplicates</h3><p>Try a looser match.</p></div>'}`;
}

// ---- Changes & versions ---------------------------------------------------------------------

function deckSignature() {
  const d = deck();
  return `${d?.id}|${(d?.cards || []).map((c) => `${c.deck_card_id}:${c.quantity}:${c.board_type}`).join(',')}`;
}

async function loadHistory(force = false) {
  const d = deck();
  if (!d) return;
  const signature = deckSignature();
  if (!force && history.deckId === d.id && history.signature === signature && history.changes) return;
  if (history.loading) return;
  history.loading = true;
  try {
    const [h, v] = await Promise.all([api.getDeckHistory(d.id, 20000), api.getDeckVersions(d.id)]);
    history.deckId = d.id;
    history.signature = signature;
    history.changes = h.changes;
    history.versions = v.versions;
  } catch (error) {
    showToast('Failed to load history: ' + error.message, 'error');
    history.changes = history.changes || [];
    history.versions = history.versions || [];
  } finally {
    history.loading = false;
  }
  if (['changes', 'compare'].includes(tab) && host.isInsightsOpen()) renderCubeInsights();
}

function needHistory() {
  const d = deck();
  if (!d) return false;
  if (history.deckId !== d.id || history.signature !== deckSignature() || !history.changes) {
    loadHistory();
    return history.deckId !== d.id || !history.changes;
  }
  return false;
}

const formatDate = (value) => parseTimestamp(value)?.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) || '';
const monthLabel = (key) => new Date(`${key}-01T00:00:00Z`).toLocaleDateString(undefined, { year: 'numeric', month: 'short', timeZone: 'UTC' });

function renderChanges(cards) {
  if (needHistory()) return '<div class="legality-loading">Loading history…</div>';
  const versions = history.versions || [];
  const since = versions.find((v) => String(v.id) === churnSince);
  const c = analyzeChurn(history.changes, cards, { since: since?.created_at || null, afterId: since?.last_change_id ?? null });

  const shown = c.categories.filter((x) => x.current || x.added || x.cut);
  const maxChurn = Math.max(0.01, ...shown.map((x) => x.churn));
  const monoChurn = shown.filter((x) => COLORS.includes(x.id));
  const most = monoChurn.length ? monoChurn.reduce((a, b) => (b.churn > a.churn ? b : a)) : null;
  const avgChurn = monoChurn.length ? monoChurn.reduce((s, x) => s + x.churn, 0) / monoChurn.length : 0;
  const rows = shown.map((x) => `<tr>
      <th scope="row">${categoryIcon(x.id)} ${x.label}</th>
      <td class="num">${x.current}</td>
      <td class="num ins-add">${x.added ? `+${x.added}` : ''}</td>
      <td class="num ins-cut">${x.cut ? `−${x.cut}` : ''}</td>
      <td class="num">${x.current ? pct(x.churn) : '–'}</td>
      <td class="an-bar-cell">${bar(x.churn, maxChurn, `${pct(x.churn)} swapped out`)}</td>
      <td>${most && x.id === most.id && most.churn > avgChurn * 1.4 && most.cut >= 3 ? '<span class="an-diff" data-dir="over">Tinkered most</span>' : ''}</td>
    </tr>`).join('');

  const cats = COLOR_CATEGORIES.filter((cat) => c.months.some((m) => m.byCat[cat.id].added || m.byCat[cat.id].cut));
  const maxMonth = Math.max(1, ...c.months.flatMap((m) => cats.map((cat) => m.byCat[cat.id].added + m.byCat[cat.id].cut)));
  const monthRows = c.months.slice().reverse().map((m) => `<tr><th scope="row">${monthLabel(m.month)}</th>${cats.map((cat) => {
    const { added, cut } = m.byCat[cat.id];
    return `<td class="an-heat" data-level="${heatLevel(added + cut, maxMonth)}">${added || cut ? `<span class="ins-add">${added ? `+${added}` : ''}</span> <span class="ins-cut">${cut ? `−${cut}` : ''}</span>` : ''}</td>`;
  }).join('')}</tr>`).join('');

  const versionRows = versions.map((v) => {
    const after = parseTimestamp(v.created_at);
    const isAfter = (ch) => (v.last_change_id != null && ch.id != null ? ch.id > v.last_change_id : parseTimestamp(ch.created_at) > after);
    const since2 = (history.changes || []).filter((ch) => ch.board_type === 'mainboard' && isAfter(ch));
    const changed = since2.reduce((s, ch) => s + (Number(ch.quantity) || 1), 0);
    return `<tr>
      <th scope="row">${escapeHtml(v.name)}</th>
      <td class="muted">${formatDate(v.created_at)}</td>
      <td class="num">${v.card_count}</td>
      <td class="num muted">${changed ? `${changed} since` : 'no changes since'}</td>
      <td class="ins-actions">
        <button type="button" class="btn btn-ghost btn-sm" data-ins-version-compare="${v.id}"><i class="ph ph-arrows-left-right"></i> Compare</button>
        <button type="button" class="btn btn-ghost btn-sm danger" data-ins-version-delete="${v.id}" aria-label="Delete version ${escapeHtml(v.name)}"><i class="ph ph-trash"></i></button>
      </td></tr>`;
  }).join('');

  const today = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  return `
    <div class="an-grid">
      <section class="an-section an-wide">
        <h3>Versions</h3>
        <p class="an-note">Save the cube as it is now, before an update or an event, so you can compare against it later and look at changes since.</p>
        <div class="ins-version-new">
          <input type="text" data-ins-version-name data-ins-focus="version-name" maxlength="80" placeholder="Name, e.g. ${escapeHtml(today)} update" aria-label="Version name">
          <button type="button" class="btn btn-primary btn-sm" data-ins-version-save><i class="ph ph-floppy-disk"></i> Save version</button>
        </div>
        ${versions.length ? `<table class="an-table"><thead><tr><th>Name</th><th>Saved</th><th class="num">Cards</th><th class="num">Changes</th><th></th></tr></thead><tbody>${versionRows}</tbody></table>` : '<p class="an-note">No saved versions yet.</p>'}
      </section>
      <section class="an-section an-wide">
        <h3>Churn by color
          <label class="ins-since">Since <select data-ins-since>
            <option value="">the beginning</option>
            ${versions.map((v) => `<option value="${v.id}" ${String(v.id) === churnSince ? 'selected' : ''}>${escapeHtml(v.name)} (${formatDate(v.created_at)})</option>`).join('')}
          </select></label></h3>
        <p class="an-note">Cards added and cut from the main cube, and the cuts as a share of the color's size today: how much of it has been swapped out. A color you keep tinkering with is one you're unsure of, and if you track play results its numbers are made of more short-lived cards.${c.first ? ` ${c.count} changes from ${formatDate(c.first)} to ${formatDate(c.last)}.` : ''}</p>
        ${c.count ? `<table class="an-table"><thead><tr><th></th><th class="num">Now</th><th class="num">Added</th><th class="num">Cut</th><th class="num">Churn</th><th></th><th></th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="an-note">No changes recorded in this range. Changes are recorded from when a deck is a cube.</p>'}
      </section>
      ${c.months.length > 1 ? `<section class="an-section an-wide">
        <h3>Month by month</h3>
        <table class="an-table an-heat-table"><thead><tr><th></th>${cats.map((cat) => `<th class="num" title="${cat.label}">${categoryIcon(cat.id)}</th>`).join('')}</tr></thead><tbody>${monthRows}</tbody></table>
      </section>` : ''}
    </div>`;
}

async function saveVersion() {
  const input = container().querySelector('[data-ins-version-name]');
  const name = input?.value.trim() || new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  try {
    const { version } = await api.createDeckVersion(host.getDeckId(), name);
    history.versions = [version, ...(history.versions || [])];
    showToast(`Saved version "${version.name}"`, 'success', 1500);
    renderCubeInsights();
  } catch (error) {
    showToast('Failed to save version: ' + error.message, 'error');
  }
}

// ---- Compare --------------------------------------------------------------------------------

async function runCompare() {
  const cards = deck()?.cards || [];
  compare.loading = true;
  renderCubeInsights();
  try {
    let resolved;
    if (compare.source === 'paste') {
      if (!compare.text.trim()) throw new Error('Paste a list first');
      resolved = await api.resolveCards({ text: compare.text });
      compare.label = 'Pasted list';
    } else {
      const version = (history.versions || []).find((v) => String(v.id) === compare.source);
      if (!version) throw new Error('Pick a version');
      // Cards still in the cube don't need looking up
      const have = new Map(cubeCards(cards).map((c) => [nameKey(c.name), c]));
      const unknown = version.cards.filter(([name]) => !have.has(nameKey(name)));
      const looked = unknown.length ? await api.resolveCards({ names: unknown }) : { cards: [], missing: [] };
      const fromDeck = version.cards.filter(([name]) => have.has(nameKey(name))).map(([name, quantity]) => {
        const { deck_card_id: _, ...card } = have.get(nameKey(name));
        return { ...card, quantity, board_type: 'mainboard', color_category: null };
      });
      resolved = { cards: [...fromDeck, ...looked.cards], missing: looked.missing };
      compare.label = version.name;
    }
    compare.result = compareCubes(cards, resolved.cards);
    compare.missing = resolved.missing || [];
  } catch (error) {
    showToast(error.message, 'warning');
    compare.result = null;
  } finally {
    compare.loading = false;
  }
  renderCubeInsights();
}

function renderCompare() {
  if (needHistory()) return '<div class="legality-loading">Loading…</div>';
  const versions = history.versions || [];
  const source = compare.source || (versions.length ? String(versions[0].id) : 'paste');
  compare.source = source;
  const picker = `<div class="ins-compare-pick">
      <label>Compare this cube with <select data-ins-compare-source>
        ${versions.map((v) => `<option value="${v.id}" ${source === String(v.id) ? 'selected' : ''}>Version: ${escapeHtml(v.name)} (${formatDate(v.created_at)})</option>`).join('')}
        <option value="paste" ${source === 'paste' ? 'selected' : ''}>A pasted list</option>
      </select></label>
      ${source === 'paste' ? `<textarea data-ins-compare-text data-ins-focus="compare-text" rows="6" placeholder="Paste another cube: one card per line, a Moxfield or Arena list, or a CubeCobra CSV export">${escapeHtml(compare.text)}</textarea>` : ''}
      <button type="button" class="btn btn-primary btn-sm" data-ins-compare-run ${compare.loading ? 'disabled' : ''}><i class="ph ph-arrows-left-right"></i> ${compare.loading ? 'Comparing…' : 'Compare'}</button>
    </div>`;
  const r = compare.result;
  if (!r) return `<p class="an-note ins-lede">See how this cube differs from a saved version or from someone else's list: overlap, what each has that the other doesn't, and how the color balance, curve and fixing compare.</p>${picker}`;

  const a = r.ours;
  const b = r.theirs;
  const delta = (x, y, fmt = (v) => v) => {
    const d = x - y;
    if (Math.abs(d) < 1e-9) return '<td class="num muted">–</td>';
    return `<td class="num ${d > 0 ? 'ins-add' : 'ins-cut'}">${d > 0 ? '+' : '−'}${fmt(Math.abs(d))}</td>`;
  };
  const share = (shape, id) => (shape.total ? shape.categories[id].count / shape.total : 0);
  const shapeRows = COLOR_CATEGORIES.filter((c) => a.categories[c.id].count || b.categories[c.id].count).map((c) => `<tr>
      <th scope="row">${categoryIcon(c.id)} ${c.label}</th>
      <td class="num">${a.categories[c.id].count} <small class="muted">${pct(share(a, c.id))}</small></td>
      <td class="num">${b.categories[c.id].count} <small class="muted">${pct(share(b, c.id))}</small></td>
      ${delta(share(a, c.id) * 100, share(b, c.id) * 100, (v) => `${Math.round(v)} pts`)}
    </tr>`).join('');
  const metric = (label, x, y, fmt) => `<tr><th scope="row">${label}</th><td class="num">${fmt(x)}</td><td class="num">${fmt(y)}</td>${delta(x, y, fmt)}</tr>`;
  const creaturePct = (s) => (s.total ? (s.creatures / s.total) * 100 : 0);
  const fixingPer = (s) => (s.total ? (s.fixingTotal / s.total) * 100 : 0);

  const grouped = (list) => COLOR_CATEGORIES.map((cat) => {
    const inCat = list.filter((c) => colorCategoryOf(c) === cat.id);
    if (!inCat.length) return '';
    return `<div class="ins-compare-group"><h5>${categoryIcon(cat.id)} ${cat.label} <span class="muted">${qtySum(inCat)}</span></h5>${chipList(inCat)}</div>`;
  }).join('');

  return `${picker}
    <div class="an-tiles">
      <div class="an-tile"><span class="an-tile-label">This cube</span><span class="an-tile-value">${a.total}</span><span class="an-tile-sub">${a.unique} unique</span></div>
      <div class="an-tile"><span class="an-tile-label">${escapeHtml(compare.label)}</span><span class="an-tile-value">${b.total}</span><span class="an-tile-sub">${b.unique} unique</span></div>
      <div class="an-tile"><span class="an-tile-label">In both</span><span class="an-tile-value">${r.shared}</span><span class="an-tile-sub">${pct(r.overlap)} overlap</span></div>
      <div class="an-tile"><span class="an-tile-label">Only here / only there</span><span class="an-tile-value">${qtySum(r.onlyOurs)}<small> / ${qtySum(r.onlyTheirs)}</small></span><span class="an-tile-sub">cards</span></div>
    </div>
    ${compare.missing.length ? `<p class="an-note">Couldn't find ${compare.missing.length} card${compare.missing.length === 1 ? '' : 's'}: ${escapeHtml(compare.missing.slice(0, 20).map((n) => (n.length > 60 ? `${n.slice(0, 59)}…` : n)).join(', '))}${compare.missing.length > 20 ? '…' : ''}</p>` : ''}
    <div class="an-grid">
      <section class="an-section">
        <h3>Color balance</h3>
        <table class="an-table"><thead><tr><th></th><th class="num">This cube</th><th class="num">${escapeHtml(compare.label)}</th><th class="num">Share Δ</th></tr></thead><tbody>${shapeRows}</tbody></table>
      </section>
      <section class="an-section">
        <h3>Shape</h3>
        <table class="an-table"><thead><tr><th></th><th class="num">This cube</th><th class="num">${escapeHtml(compare.label)}</th><th class="num">Δ</th></tr></thead><tbody>
          ${metric('Creatures', creaturePct(a), creaturePct(b), (v) => `${Math.round(v)}%`)}
          ${metric('Avg. mana value', a.avgMv, b.avgMv, (v) => v.toFixed(2))}
          ${metric('Fixing per 100 cards', fixingPer(a), fixingPer(b), (v) => v.toFixed(1))}
          ${metric('Multicolor', a.categories.M.count + a.categories.H.count, b.categories.M.count + b.categories.H.count, (v) => String(Math.round(v)))}
          ${['0', '1', '2', '3', '4', '5', '6', '7+'].map((k) => metric(`${k} mana`, a.curve[k] || 0, b.curve[k] || 0, (v) => String(Math.round(v)))).join('')}
        </tbody></table>
      </section>
      <section class="an-section">
        <h3>Only in this cube <span class="muted">${qtySum(r.onlyOurs)}</span></h3>
        ${r.onlyOurs.length ? grouped(r.onlyOurs) : '<p class="an-note">Nothing.</p>'}
      </section>
      <section class="an-section">
        <h3>Only in ${escapeHtml(compare.label)} <span class="muted">${qtySum(r.onlyTheirs)}</span></h3>
        ${r.onlyTheirs.length ? grouped(r.onlyTheirs) : '<p class="an-note">Nothing.</p>'}
      </section>
    </div>`;
}

// ---- Simulated drafts -----------------------------------------------------------------------

const cubeSettings = () => ({ ...DEFAULT_CUBE_SETTINGS, ...(deck()?.settings || {}) });

function runSimulation() {
  const d = deck();
  if (!d || simulation.running) return;
  const s = cubeSettings();
  const sim = createSimulation(d.cards, {
    runs: Math.max(10, Math.min(1000, Number(simRuns) || 200)),
    seats: Number(s.seats) || 8,
    packsPerPlayer: Number(s.packsPerPlayer) || 3,
    packSize: Number(s.packSize) || 15,
    archetypes: d.settings?.archetypes,
  });
  simulation.running = sim;
  simulation.deckId = d.id;
  simulation.signature = deckSignature();
  renderCubeInsights();
  // A few drafts at a time, so the page stays responsive and shows progress
  const tick = () => {
    if (simulation.running !== sim) return;
    const started = performance.now();
    while (!sim.finished && performance.now() - started < 40) sim.step(2);
    const bar = container().querySelector('[data-ins-sim-progress]');
    if (bar) {
      bar.style.width = `${Math.round((sim.done / sim.settings.runs) * 100)}%`;
      container().querySelector('[data-ins-sim-count]').textContent = `${sim.done} / ${sim.settings.runs}`;
    }
    if (sim.finished) {
      simulation.result = sim.result();
      simulation.running = null;
      if (host.isInsightsOpen() && tab === 'simulate') renderCubeInsights();
      return;
    }
    setTimeout(tick, 0);
  };
  setTimeout(tick, 0);
}

function renderSimulation() {
  const s = cubeSettings();
  const running = simulation.running;
  const r = simulation.deckId === deck()?.id ? simulation.result : null;
  const controls = `<div class="cube-table-controls ins-sim-controls">
      <label>Drafts <select data-ins-sim-runs ${running ? 'disabled' : ''}>${['50', '200', '500', '1000'].map((n) => `<option ${simRuns === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <span class="muted">${Number(s.seats) || 8} players · ${Number(s.packsPerPlayer) || 3} packs of ${Number(s.packSize) || 15} (change in Cube settings)</span>
      ${running
        ? `<span class="ins-sim-bar"><span data-ins-sim-progress style="width:${Math.round((running.done / running.settings.runs) * 100)}%"></span></span><span class="muted" data-ins-sim-count>${running.done} / ${running.settings.runs}</span><button type="button" class="btn btn-ghost btn-sm" data-ins-sim-stop>Stop</button>`
        : `<button type="button" class="btn btn-primary btn-sm" data-ins-sim-run><i class="ph ph-play"></i> ${r ? 'Run again' : 'Run simulation'}</button>`}
    </div>`;
  const lede = `<p class="an-note ins-lede">Full drafts where every seat is a bot, repeated many times, to see what the cube's structure produces: which color pairs end up with enough cards, how much fixing a seat gets, how lopsided packs are, and which cards go unplayed. The bots rank cards by EDHREC popularity and rarity and settle into two colors. They know nothing about synergy or how good a card is in this cube, so read this as "the cube makes it hard to end up in Simic", not "Simic is weak".</p>`;
  if (!r) return `${lede}${controls}${running ? '' : '<div class="grid-message"><i class="ph ph-users-three"></i><h3>No simulation yet</h3><p>Run one to see how drafts of this cube tend to go.</p></div>'}`;
  if (!r.packSize) return `${lede}${controls}<div class="grid-message"><h3>The cube is too small</h3><p>There aren't enough cards to deal packs at these settings.</p></div>`;

  const stale = simulation.signature !== deckSignature() ? '<p class="an-note ins-stale"><i class="ph ph-warning"></i> The cube has changed since this ran. Run it again for current numbers.</p>' : '';
  const tiles = [
    ['Drafts', r.drafts, `${r.settings.seats} seats each`],
    ['Cards seen', pct(r.seenShare), `${r.cardsPerDraft} of ${r.cubeSize} cards per draft`],
    ['Playables', r.avgPlayables.toFixed(1), `${r.avgColored.toFixed(1)} in the pair's colors`],
    ['Decks', pct(r.deckRate), `seats with ${PLAYABLES_NEEDED}+ playables`],
    ['Fixing', r.avgFixing.toFixed(1), `${r.avgOnPairFixing.toFixed(1)} make both of the seat's colors`],
  ];

  const maxShare = Math.max(...r.pairs.map((p) => p.share), 0.01);
  const fairShare = 1 / r.pairs.length;
  const pairRows = r.pairs.map((p) => {
    const flags = [];
    if (p.share < fairShare * 0.5) flags.push('<span class="an-diff" data-dir="under">Rarely drafted</span>');
    if (p.share > fairShare * 1.6) flags.push('<span class="an-diff" data-dir="over">Most drafted</span>');
    if (p.seats && p.deckRate < 0.8) flags.push('<span class="an-diff" data-dir="under">Often short</span>');
    return `<tr><th scope="row">${pairSymbols(p.id)} ${p.name}</th>
      <td class="num">${pct(p.share)}</td><td class="an-bar-cell">${bar(p.share, maxShare, `${pct(p.share)} of seats`)}</td>
      <td class="num">${p.seats ? p.avgPlayables.toFixed(1) : '–'}</td>
      <td class="num">${p.seats ? p.avgColored.toFixed(1) : '–'}</td>
      <td class="num">${p.seats ? pct(p.deckRate) : '–'}</td>
      <td class="num">${p.seats ? p.avgFixing.toFixed(1) : '–'}</td>
      <td>${flags.join(' ')}</td></tr>`;
  }).join('');

  const colorRows = r.colors.map((c) => {
    const d2 = c.playedShare - c.cubeShare;
    const pack = r.packs.perColor.find((x) => x.color === c.color);
    return `<tr><th scope="row">${categoryIcon(c.color)} ${CATEGORY_LABEL[c.color]}</th>
      <td class="num">${pct(c.cubeShare)}</td><td class="num">${pct(c.playedShare)}</td>
      <td class="num ${Math.abs(d2) >= 0.02 ? (d2 > 0 ? 'ins-add' : 'ins-cut') : 'muted'}">${Math.abs(d2) < 0.005 ? '–' : `${d2 > 0 ? '+' : '−'}${Math.round(Math.abs(d2) * 100)} pts`}</td>
      <td class="num">${pct(c.playRate)}</td>
      <td class="num">${pack.avg.toFixed(1)}</td>
      <td class="num ${pack.emptyRate >= 0.2 ? 'ins-cut' : ''}">${pct(pack.emptyRate)}</td></tr>`;
  }).join('');

  const seenEnough = r.cards.filter((c) => c.picked >= Math.max(3, r.drafts * r.seenShare * 0.3));
  const list = (title, note, items, value) => `<section class="an-section">
      <h3>${title}</h3><p class="an-note">${note}</p>
      ${items.length ? `<div class="ins-chips ins-chips-ranked">${items.map((c) => cardChip(c.card, `<span class="ins-chip-val">${value(c)}</span>`)).join('')}</div>` : '<p class="an-note">Not enough drafts yet.</p>'}
    </section>`;
  const earliest = [...seenEnough].sort((a, b) => a.avgPick - b.avgPick).slice(0, 20);
  const latest = [...seenEnough].sort((a, b) => b.avgPick - a.avgPick).slice(0, 20);
  const unplayed = [...seenEnough].filter((c) => !isLandCard(c.card)).sort((a, b) => a.playRate - b.playRate || b.avgPick - a.avgPick).slice(0, 20);

  const archRows = r.archetypes.map((a) => `<tr><th scope="row">${a.colors ? pairSymbols(a.colors) : ''} ${escapeHtml(a.name)}</th>
      <td class="num">${pct(a.seatShare)}</td><td class="num">${a.seatShare ? a.avgCards.toFixed(1) : '–'}</td>
      <td class="num">${a.seatShare ? pct(a.coreRate) : '–'}</td>
      <td>${a.seatShare && a.coreRate < 0.3 ? '<span class="an-diff" data-dir="under">Rarely comes together</span>' : ''}</td></tr>`).join('');

  return `${lede}${controls}${stale}
    <div class="an-tiles">${tiles.map(([label, value, sub]) => `<div class="an-tile"><span class="an-tile-label">${label}</span><span class="an-tile-value">${value}</span><span class="an-tile-sub">${sub}</span></div>`).join('')}</div>
    <div class="an-grid">
      <section class="an-section an-wide">
        <h3>Color pairs</h3>
        <p class="an-note">Each seat's pair is the two colors it drafted most. Playables are nonland cards it can cast in that pair, colorless ones included; "in colors" leaves colorless out, which shows how deep the colors themselves run. A deck needs about ${PLAYABLES_NEEDED}. Fixing counts lands and rocks that make both colors.</p>
        <table class="an-table"><thead><tr><th></th><th class="num">Seats</th><th></th><th class="num">Playables</th><th class="num">In colors</th><th class="num">${PLAYABLES_NEEDED}+</th><th class="num">Fixing</th><th></th></tr></thead><tbody>${pairRows}</tbody></table>
      </section>
      <section class="an-section an-wide">
        <h3>Colors and packs</h3>
        <p class="an-note">Each color's share of the cube's colored cards against its share of the colored cards that end up in a seat's two colors. "Played" is how many of the color's drafted cards made it into the drafter's colors: low means the color gets taken and then abandoned. Then how many mono-colored cards of each color a pack holds. ${pct(r.packs.noFixingRate)} of packs had no fixing at all (${r.packs.avgFixing.toFixed(1)} fixing cards per pack on average).</p>
        <table class="an-table"><thead><tr><th></th><th class="num">Of the cube</th><th class="num">Of decks</th><th class="num">Δ</th><th class="num">Played</th><th class="num">Per pack</th><th class="num">Packs with none</th></tr></thead><tbody>${colorRows}</tbody></table>
      </section>
      ${list('Taken earliest', 'Lowest average pick within the pack (1 is first pick). Mostly reflects EDHREC popularity, so it shows what bots chase, not the best cards.', earliest, (c) => c.avgPick.toFixed(1))}
      ${list('Left latest', 'Highest average pick within the pack: cards that go around the table.', latest, (c) => c.avgPick.toFixed(1))}
      ${list('Rarely in the drafter\'s colors', 'Picked, then left out of the seat\'s two colors: three-color cards, cards outside the common pairs, or cards bots take before settling in. Candidates for a look.', unplayed, (c) => pct(c.playRate))}
      ${r.archetypes.length ? `<section class="an-section">
        <h3>Archetypes</h3>
        <p class="an-note">Seats whose pair fits the archetype's colors, the tagged cards they ended up with, and how often that was ${ARCHETYPE_CORE} or more. Bots don't draft for archetypes, so this is what falls into a deck by color alone.</p>
        <table class="an-table"><thead><tr><th></th><th class="num">Seats</th><th class="num">Tagged cards</th><th class="num">${ARCHETYPE_CORE}+</th><th></th></tr></thead><tbody>${archRows}</tbody></table>
      </section>` : ''}
    </div>`;
}

const isLandCard = (card) => /\bLand\b/.test(String(card.type_line || '').split(' // ')[0]);

// ---- Events ---------------------------------------------------------------------------------

async function onClick(e) {
  if (!host.isInsightsOpen()) return;
  const t = e.target;
  const tabBtn = t.closest('[data-ins-tab]');
  if (tabBtn) {
    tab = tabBtn.dataset.insTab;
    writePref('cubeInsightsTab', tab);
    drill = null;
    renderCubeInsights();
    return;
  }
  const drillBtn = t.closest('[data-ins-drill]');
  if (drillBtn) {
    drill = drill === drillBtn.dataset.insDrill ? null : drillBtn.dataset.insDrill;
    renderCubeInsights();
    return;
  }
  if (t.closest('[data-ins-drill-close]')) {
    drill = null;
    renderCubeInsights();
    return;
  }
  const edit = t.closest('[data-ins-edit]');
  if (edit) {
    host.editCard(edit, edit.dataset.insEdit);
    return;
  }

  const arch = t.closest('[data-ins-arch]')?.dataset.insArch;
  if (arch) {
    if (arch === 'edit') archetypeDraft = savedArchetypes().map((a) => ({ ...a }));
    else if (arch === 'pairs') archetypeDraft = defaultArchetypes();
    else if (arch === 'add') archetypeDraft.push({ name: '', colors: '' });
    else if (arch === 'cancel') archetypeDraft = null;
    else if (arch === 'save') {
      const list = normalizeArchetypes(archetypeDraft);
      try {
        await host.saveSettings({ ...(deck().settings || {}), archetypes: list });
        archetypeDraft = null;
        showToast('Archetypes saved', 'success', 1500);
      } catch (error) {
        showToast('Failed to save archetypes: ' + error.message, 'error');
        return;
      }
    }
    renderCubeInsights();
    return;
  }
  const colorToggle = t.closest('[data-ins-arch-color]');
  if (colorToggle && archetypeDraft) {
    const [i, c] = colorToggle.dataset.insArchColor.split(':');
    const a = archetypeDraft[Number(i)];
    a.colors = a.colors.includes(c) ? a.colors.replace(c, '') : COLORS.filter((x) => x === c || a.colors.includes(x)).join('');
    renderCubeInsights();
    return;
  }
  const archRemove = t.closest('[data-ins-arch-remove]');
  if (archRemove && archetypeDraft) {
    archetypeDraft.splice(Number(archRemove.dataset.insArchRemove), 1);
    renderCubeInsights();
    return;
  }

  if (t.closest('[data-ins-version-save]')) {
    saveVersion();
    return;
  }
  const vCompare = t.closest('[data-ins-version-compare]');
  if (vCompare) {
    tab = 'compare';
    writePref('cubeInsightsTab', tab);
    compare.source = vCompare.dataset.insVersionCompare;
    runCompare();
    return;
  }
  const vDelete = t.closest('[data-ins-version-delete]');
  if (vDelete) {
    const version = (history.versions || []).find((v) => String(v.id) === vDelete.dataset.insVersionDelete);
    if (!version) return;
    const ok = await confirmDialog({ title: `Delete version "${version.name}"?`, message: 'The cube itself is not changed.', confirmText: 'Delete', danger: true });
    if (!ok) return;
    try {
      await api.deleteDeckVersion(host.getDeckId(), version.id);
      history.versions = history.versions.filter((v) => v.id !== version.id);
      if (churnSince === String(version.id)) churnSince = '';
      if (compare.source === String(version.id)) compare = { ...compare, source: '', result: null };
      renderCubeInsights();
    } catch (error) {
      showToast('Failed to delete version: ' + error.message, 'error');
    }
    return;
  }
  if (t.closest('[data-ins-compare-run]')) runCompare();
  if (t.closest('[data-ins-sim-run]')) runSimulation();
  if (t.closest('[data-ins-sim-stop]')) simulation.running = null;
}

function onChange(e) {
  if (!host.isInsightsOpen()) return;
  const t = e.target;
  if (t.matches('[data-ins-dup-strict]')) {
    dupStrictness = t.value;
    writePref('cubeDupStrictness', dupStrictness);
  } else if (t.matches('[data-ins-dup-lands]')) {
    dupLands = t.checked;
  } else if (t.matches('[data-ins-since]')) {
    churnSince = t.value;
  } else if (t.matches('[data-ins-sim-runs]')) {
    simRuns = t.value;
    writePref('cubeSimRuns', simRuns);
    return;
  } else if (t.matches('[data-ins-compare-source]')) {
    compare.source = t.value;
    compare.result = null;
  } else return;
  renderCubeInsights();
}
