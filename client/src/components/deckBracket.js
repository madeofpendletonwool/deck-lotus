/**
 * Commander bracket on the deck page: a chip in the deck header, a summary at the top of the stats
 * panel, and a dialog with every reason, what would move the deck up or down, Commander
 * Spellbook's second opinion, and the picker for setting the bracket by hand (1-5, or follow the
 * estimate). Commander decks only. Self-contained: deckBuilder.js calls load() and changed().
 *
 * The estimate itself is worked out on the server (src/services/bracketService.js, with the rules
 * in shared/brackets.js) and stored, so it's only redone when the list or the data behind it
 * changes.
 */
import api from '../services/api.js';
import { showToast, debounce } from '../utils/ui.js';
import { BRACKETS, bracketLabel, bracketName, hasBrackets } from '../../../shared/brackets.js';
import '../styles/brackets.css';

const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const SOURCE_LABEL = {
  mtgjson: 'MTGJSON card data',
  scryfall: 'Scryfall',
  'built-in': 'the list built into Deck Lotus (February 2026)',
};

const RULES_LINK = 'https://magic.wizards.com/en/news/announcements/introducing-commander-brackets-beta';
const UPDATE_LINK = 'https://magic.wizards.com/en/news/announcements/commander-brackets-beta-update-october-21-2025';

/** The round number badge, colored by bracket. */
export function bracketBadge(n, { size = '', title = '', hand = false, stale = false } = {}) {
  if (!n) return '';
  return `<span class="bk-badge bk-${n}${size ? ` bk-${size}` : ''}${stale ? ' is-stale' : ''}" title="${esc(title || bracketLabel(n))}">${n}${hand ? '<i class="ph ph-hand-pointing bk-hand" aria-hidden="true"></i>' : ''}</span>`;
}

/** The deck list's tag for a deck: "B3", marked when picked by hand, dimmed when out of date. */
export function bracketTag(bracket) {
  if (!bracket?.effective) return '';
  const n = bracket.effective;
  const hand = bracket.chosen != null;
  const parts = [bracketLabel(n)];
  if (hand) parts.push(bracket.suggested && bracket.suggested !== bracket.chosen ? `picked by hand; the estimate says ${bracket.suggested}` : 'picked by hand');
  else parts.push('estimated');
  if (bracket.stale && !hand) parts.push('out of date, open the deck to update');
  return `<span class="bk-tag bk-${n}${bracket.stale && !hand ? ' is-stale' : ''}" title="${esc(parts.join(' · '))}">B${n}${hand ? '<i class="ph ph-hand-pointing" aria-hidden="true"></i>' : ''}</span>`;
}

export class DeckBracket {
  constructor({ getDeck, getDeckId }) {
    this.getDeck = getDeck;
    this.getDeckId = getDeckId;
    this.data = null;
    this.loadingFor = null;
    this.seq = 0;
    this.loadedAt = 0;
    const later = debounce(() => this.refresh(), 900);
    // The deck page reloads its stats right after opening a deck; load() already covers that
    this.changed = () => {
      if (Date.now() - this.loadedAt > 1500) later();
    };
    this.mount();
  }

  mount() {
    const status = document.getElementById('deck-format-status');
    this.chip = document.createElement('button');
    this.chip.type = 'button';
    this.chip.className = 'bk-chip hidden';
    this.chip.id = 'deck-bracket-chip';
    this.chip.addEventListener('click', () => this.openDetails());
    status?.insertAdjacentElement('afterend', this.chip);

    const stats = document.getElementById('deck-stats');
    this.section = document.createElement('section');
    this.section.className = 'stat-section bk-panel hidden';
    this.section.id = 'deck-bracket-panel';
    stats?.parentElement?.insertBefore(this.section, stats);
    this.section.addEventListener('click', (e) => {
      if (e.target.closest('[data-bk-open]')) this.openDetails();
    });
  }

  applies() {
    return hasBrackets(this.getDeck()?.format);
  }

  /** A deck was opened: show what its JSON says at once, then the full estimate. */
  load(deck) {
    this.data = null;
    this.loadedAt = Date.now();
    this.seq++;
    if (!this.applies()) return this.hide();
    if (deck?.bracket) this.renderCompact(deck.bracket);
    else this.renderLoading();
    this.refresh();
  }

  hide() {
    this.chip.classList.add('hidden');
    this.section.classList.add('hidden');
  }

  renderLoading() {
    this.chip.classList.remove('hidden');
    this.section.classList.remove('hidden');
    this.chip.innerHTML = '<span class="bk-chip-label">Bracket</span><span class="muted">…</span>';
    this.section.innerHTML = '<h4>Commander bracket</h4><p class="muted bk-small">Working it out…</p>';
  }

  /** Fetch the estimate (worked out again on the server when the list changed). */
  async refresh({ force = false } = {}) {
    if (!this.applies()) return this.hide();
    const deckId = this.getDeckId();
    const seq = ++this.seq;
    try {
      const data = await api.getDeckBracket(deckId, { refresh: force });
      if (seq !== this.seq || deckId !== this.getDeckId()) return;
      if (!data.applicable) return this.hide();
      this.data = data;
      const deck = this.getDeck();
      if (deck) deck.bracket = { chosen: data.chosen, suggested: data.suggested, effective: data.effective, label: data.label, stale: false };
      this.render();
      if (this.dialogOpen()) this.renderDialog();
    } catch (error) {
      if (seq !== this.seq) return;
      this.section.innerHTML = `<h4>Commander bracket</h4><p class="muted bk-small">Couldn’t work out the bracket: ${esc(error.message)}</p>`;
    }
  }

  chipHtml(b) {
    const n = b.effective;
    const hand = b.chosen != null;
    return `<span class="bk-chip-label">Bracket</span>${bracketBadge(n, { size: 'sm', hand })}<span class="bk-chip-name">${esc(bracketName(n))}</span>${hand && b.suggested && b.suggested !== b.chosen ? `<span class="bk-chip-est">est. ${b.suggested}</span>` : ''}`;
  }

  renderCompact(b) {
    if (!b?.effective) return this.renderLoading();
    this.chip.classList.remove('hidden');
    this.section.classList.remove('hidden');
    this.chip.innerHTML = this.chipHtml(b);
    this.chip.title = `${bracketLabel(b.effective)} — see why`;
    this.section.innerHTML = `<h4>Commander bracket</h4><div class="bk-summary">${bracketBadge(b.effective, { size: 'lg' })}<div><strong>${esc(bracketName(b.effective))}</strong><div class="muted bk-small">Checking…</div></div></div>`;
  }

  render() {
    const d = this.data;
    if (!d) return;
    this.chip.classList.remove('hidden');
    this.section.classList.remove('hidden');
    this.chip.innerHTML = this.chipHtml(d);
    this.chip.title = `${bracketLabel(d.effective)} — see why`;
    const hand = d.chosen != null;
    const sub = hand
      ? (d.suggested === d.chosen ? 'Your pick, same as the estimate' : `Your pick · the estimate says ${d.suggested} (${esc(bracketName(d.suggested))})`)
      : 'Estimated from the list';
    const top = d.reasons.slice(0, 3);
    this.section.innerHTML = `
      <div class="bk-panel-head"><h4>Commander bracket</h4><button type="button" class="btn btn-ghost btn-sm" data-bk-open>Details</button></div>
      <div class="bk-summary">
        ${bracketBadge(d.effective, { size: 'lg', hand })}
        <div><strong>${esc(bracketName(d.effective))}</strong><div class="muted bk-small">${sub}</div></div>
      </div>
      ${top.length
        ? `<ul class="bk-mini">${top.map((r) => `<li>${bracketBadge(r.bracket, { size: 'xs' })}<span>${esc(r.title)}</span></li>`).join('')}${d.reasons.length > 3 ? `<li class="muted">+${d.reasons.length - 3} more</li>` : ''}</ul>`
        : '<p class="muted bk-small">No Game Changers, combos, extra turns or land denial.</p>'}
    `;
  }

  dialogOpen() {
    const modal = document.getElementById('modal');
    return modal && !modal.classList.contains('hidden') && !!document.getElementById('bk-dialog');
  }

  async openDetails() {
    const modal = document.getElementById('modal');
    const body = document.getElementById('modal-body');
    body.innerHTML = '<div id="bk-dialog" class="bk-dialog"><p class="muted">Loading…</p></div>';
    modal.classList.remove('hidden');
    if (!this.data) await this.refresh();
    this.renderDialog();
  }

  renderDialog() {
    const host = document.getElementById('bk-dialog');
    const d = this.data;
    if (!host || !d) return;
    const hand = d.chosen != null;
    const n = d.effective;
    const turns = BRACKETS.find((b) => b.n === n)?.turns;
    const sb = d.spellbook;
    const sbHtml = !d.spellbookEnabled
      ? 'Off. Turn it on to have Commander Spellbook check the list too (it gets the card names, nothing else).'
      : sb?.error
        ? `Unavailable right now (${esc(sb.error)}). The estimate above is Deck Lotus’s own.`
        : sb?.tag
          ? `<a href="https://commanderspellbook.com" target="_blank" rel="noopener">Commander Spellbook</a> rates it <strong>${esc(sb.label)}</strong>${sb.bracket ? ` (bracket ${sb.bracket})` : ''}. Its card and combo checks are folded into the estimate.`
          : 'Not asked yet.';
    const src = d.sources || {};
    const gc = src.gameChangers || {};
    const tags = src.tags || {};
    const combos = src.combos || {};
    host.innerHTML = `
      <header class="bk-hero">
        ${bracketBadge(n, { size: 'xl', hand })}
        <div>
          <h2>${esc(bracketLabel(n))}</h2>
          <p class="muted">${hand
            ? (d.suggested === d.chosen ? 'Picked by hand; the estimate agrees.' : `Picked by hand. The estimate says <strong>${esc(bracketLabel(d.suggested))}</strong>.`)
            : 'Estimated from the list. Pick one by hand if your playgroup sees it differently.'}
            ${turns ? ` ${esc(turns)}` : ''}</p>
        </div>
      </header>

      <div class="bk-picker" role="radiogroup" aria-label="Bracket">
        <button type="button" class="bk-pick${hand ? '' : ' active'}" data-pick="" role="radio" aria-checked="${!hand}">
          <span class="bk-pick-n">Auto</span><span class="bk-pick-name" title="Follow the estimate">Estimate: ${d.suggested}</span>
        </button>
        ${BRACKETS.map((b) => `<button type="button" class="bk-pick bk-${b.n}${d.chosen === b.n ? ' active' : ''}" data-pick="${b.n}" role="radio" aria-checked="${d.chosen === b.n}">
          <span class="bk-pick-n">${b.n}</span><span class="bk-pick-name">${esc(b.name)}</span>
        </button>`).join('')}
      </div>

      ${d.cedhHint ? '<p class="bk-callout"><i class="ph ph-lightning"></i> This looks like a cEDH list: early combos, lots of tutors and fast mana. If it’s built for the cEDH metagame, pick Bracket 5.</p>' : ''}

      <section class="bk-block">
        <h3>Why ${esc(bracketLabel(d.suggested))}</h3>
        ${d.reasons.length ? `<ul class="bk-reasons">${d.reasons.map((r) => this.reasonHtml(r, d.suggested)).join('')}</ul>`
          : '<p class="muted">Nothing on the lists: no Game Changers, two-card combos, extra turns or mass land denial. That’s Bracket 2; Bracket 1 is about theme over power, so it’s yours to pick.</p>'}
      </section>

      ${d.notes.length ? `<section class="bk-block"><h3>Also counted</h3><ul class="bk-reasons">${d.notes.map((r) => this.reasonHtml(r, null)).join('')}</ul></section>` : ''}

      <div class="bk-moves">
        ${d.suggested > 1 ? `<section class="bk-block"><h3><i class="ph ph-arrow-down"></i> To get to ${esc(bracketLabel(Math.max(1, d.suggested - 1)))}</h3><ul class="bk-list">${d.moveDown.map((m) => `<li>${esc(m)}</li>`).join('')}</ul></section>` : ''}
        ${d.suggested < 5 ? `<section class="bk-block"><h3><i class="ph ph-arrow-up"></i> What would make it ${esc(bracketLabel(Math.min(5, d.suggested + 1)))}</h3><ul class="bk-list">${d.moveUp.map((m) => `<li>${esc(m)}</li>`).join('')}</ul></section>` : ''}
      </div>

      <section class="bk-block bk-second">
        <h3>Second opinion</h3>
        <p class="bk-small">${sbHtml}</p>
        <label class="checkbox-row bk-small"><input type="checkbox" data-bk-spellbook ${d.spellbookEnabled ? 'checked' : ''}> Ask Commander Spellbook</label>
      </section>

      <footer class="bk-foot muted bk-small">
        <p>Game Changers from ${esc(SOURCE_LABEL[gc.source] || gc.source || '—')} (${gc.count ?? '—'} cards).
          Land denial, extra turns and tutors from ${tags.source === 'scryfall' ? `Scryfall’s card tags${tags.syncedAt ? `, synced ${esc(new Date(tags.syncedAt).toLocaleDateString())}` : ''}` : 'the built-in lists and rules text'}.
          Combos: ${combos.count ? `${Number(combos.count).toLocaleString()} from Commander Spellbook` : (src.comboSync?.syncing ? 'downloading from Commander Spellbook…' : 'none downloaded yet')}.
          Worked out ${d.computed_at ? esc(new Date(`${String(d.computed_at).replace(' ', 'T')}Z`).toLocaleString()) : 'just now'}.</p>
        <p>Rules: <a href="${RULES_LINK}" target="_blank" rel="noopener">Commander Brackets</a> and the
          <a href="${UPDATE_LINK}" target="_blank" rel="noopener">October 2025 update</a>. Brackets are about intent, which a list can’t show; the estimate never says 1 or 5 on its own.</p>
        <button type="button" class="btn btn-ghost btn-sm" data-bk-refresh><i class="ph ph-arrows-clockwise"></i> Work it out again</button>
      </footer>
    `;
    host.querySelectorAll('[data-pick]').forEach((btn) => btn.addEventListener('click', () => this.pick(btn.dataset.pick === '' ? null : Number(btn.dataset.pick))));
    host.querySelector('[data-bk-refresh]')?.addEventListener('click', async (e) => {
      e.currentTarget.disabled = true;
      await this.refresh({ force: true });
    });
    host.querySelector('[data-bk-spellbook]')?.addEventListener('change', async (e) => {
      try {
        await api.setBracketSettings({ spellbook: e.target.checked });
        await this.refresh({ force: e.target.checked });
      } catch (error) {
        showToast(`Couldn’t save that: ${error.message}`, 'error');
      }
    });
  }

  reasonHtml(r, suggested) {
    const holds = suggested != null && r.bracket === suggested;
    const combos = (r.combos || []).slice(0, 6);
    return `<li class="bk-reason${holds ? ' is-holding' : ''}">
      ${r.bracket ? bracketBadge(r.bracket, { size: 'sm', title: `Puts the deck at Bracket ${r.bracket} or higher` }) : '<span class="bk-badge bk-sm bk-note"><i class="ph ph-info"></i></span>'}
      <div class="bk-reason-body">
        <div class="bk-reason-title">${esc(r.title)}</div>
        <div class="muted bk-small">${esc(r.detail)}</div>
        ${combos.length ? `<ul class="bk-combos">${combos.map((c) => `<li><a href="https://commanderspellbook.com/combo/${encodeURIComponent(c.id)}/" target="_blank" rel="noopener">${esc(c.cards.join(' + '))}</a>${c.templates?.length ? ` <span class="muted">+ ${esc(c.templates.join(' + '))}</span>` : ''}${c.produces?.length ? ` <span class="muted">→ ${esc(c.produces.join(', '))}</span>` : ''}</li>`).join('')}</ul>` : ''}
      </div>
    </li>`;
  }

  async pick(value) {
    const deckId = this.getDeckId();
    try {
      const { bracket } = await api.setDeckBracket(deckId, value);
      if (deckId !== this.getDeckId()) return;
      if (this.data) Object.assign(this.data, bracket);
      const deck = this.getDeck();
      if (deck) deck.bracket = bracket;
      this.render();
      this.renderDialog();
      showToast(value == null ? 'Following the estimate' : `Set to ${bracketLabel(value)}`, 'success', 1800);
    } catch (error) {
      showToast(`Couldn’t set the bracket: ${error.message}`, 'error');
    }
  }
}
