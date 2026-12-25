/**
 * "Can I play this in Phase?": a chip in the deck header with the cards Phase doesn't fully
 * support behind it, and the deck list's marker. The check runs on the server
 * (src/services/phaseCoverageService.js); everything here stays hidden without Phase, for cubes,
 * and until the server has the support data.
 */
import api from '../services/api.js';
import { phaseEnabled } from '../utils/phase.js';
import { debounce } from '../utils/ui.js';
import { GAP_LABELS } from '../../../shared/phaseCoverage.js';
import '../styles/phase.css';

const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cards = (n) => `${n} card${n === 1 ? '' : 's'}`;

/** Where the support data comes from, and whether it's about the same version as your Phase. */
export function supportNote(status) {
  const date = status.published_at ? ` from ${new Date(status.published_at).toLocaleDateString(undefined, { dateStyle: 'medium' })}` : '';
  const version = {
    same: 'Your Phase has the same card data.',
    different: 'Your Phase has different card data, so a few cards may behave differently there. Updating Phase usually fixes that.',
    unknown: 'If your Phase is older or newer, a few cards may differ.',
  }[status.installed];
  return `Based on Phase’s published card support${esc(date)}. ${version}`;
}

let deckCounts = {};

/** Read every deck's count for the deck list. Resolves to whether there's anything to show. */
export async function loadPhaseTags() {
  if (!phaseEnabled()) return false;
  try {
    deckCounts = (await api.request('/phase/coverage/decks')).decks || {};
    return true;
  } catch {
    return false; // The list works without it
  }
}

/** The deck list's marker: only on decks with cards Phase doesn't fully support. */
export function phaseTag(deckId) {
  const n = phaseEnabled() ? deckCounts[deckId]?.unsupported : 0;
  if (!n) return '';
  const label = `${cards(n)} not fully supported in Phase`;
  return `<span class="phase-tag" title="${label}" aria-label="${label}"><i class="ph ph-game-controller"></i>${n}</span>`;
}

export class DeckPhaseCheck {
  constructor({ getDeckId }) {
    this.getDeckId = getDeckId;
    this.data = null;
    this.seq = 0;
    this.loadedAt = 0;
    const later = debounce(() => this.refresh(), 900);
    // The deck page reloads its stats right after opening a deck; load() already covers that
    this.changed = () => {
      if (Date.now() - this.loadedAt > 1500) later();
    };
  }

  mount() {
    if (this.chip) return;
    this.chip = document.createElement('button');
    this.chip.type = 'button';
    this.chip.className = 'phase-chip hidden';
    this.chip.id = 'deck-phase-chip';
    this.chip.addEventListener('click', () => this.openDetails());
    const after = document.getElementById('deck-bracket-chip') || document.getElementById('deck-format-status');
    after?.insertAdjacentElement('afterend', this.chip);
  }

  /** A deck was opened. */
  load() {
    this.data = null;
    this.loadedAt = Date.now();
    this.chip?.classList.add('hidden');
    return this.refresh();
  }

  async refresh() {
    if (!phaseEnabled()) return;
    this.mount();
    const deckId = this.getDeckId();
    const seq = ++this.seq;
    let data = null;
    try {
      data = await api.request(`/phase/coverage/decks/${deckId}`);
    } catch {
      // Extra information: the deck page works without it
    }
    if (seq !== this.seq || deckId !== this.getDeckId()) return;
    this.data = data;
    this.render();
  }

  render() {
    const check = this.data?.check;
    this.chip.classList.toggle('hidden', !check?.total);
    if (!check?.total) return;
    const n = check.cards.length;
    this.chip.classList.toggle('has-gaps', n > 0);
    this.chip.title = n ? `${cards(n)} not fully supported in Phase. See which.` : 'Phase supports every card in this deck';
    this.chip.setAttribute('aria-label', this.chip.title);
    this.chip.innerHTML = `Phase <i class="ph ${n ? 'ph-warning' : 'ph-check-circle'}"></i>${n ? `<strong>${n}<span> card${n === 1 ? '' : 's'}</span></strong>` : ''}`;
  }

  openDetails() {
    const { check, status } = this.data || {};
    if (!check) return;
    const n = check.cards.length;
    const unknown = check.cards.filter((c) => c.unknown).length;
    const partial = n - unknown;
    const lead = [
      n ? '' : `Yes. Phase supports all ${check.total} different cards in this deck.`,
      unknown ? `Phase doesn’t have ${unknown === 1 ? 'one of these cards' : `${unknown} of these cards`}, so it won’t accept the deck as it is.` : '',
      partial ? `${unknown ? 'Also, ' : 'Yes, but '}${partial} of ${check.total} different cards ${partial === 1 ? 'isn’t' : 'aren’t'} fully supported. You can still play ${partial === 1 ? 'it' : 'them'}, but the text below won’t work as printed.` : '',
    ].filter(Boolean).join(' ');
    document.getElementById('modal-body').innerHTML = `<div class="phase-dialog">
      <h2>Can I play this in Phase?</h2>
      <p>${lead}</p>
      ${n ? `<ul class="phase-cards">${check.cards.map((c) => this.cardHtml(c)).join('')}</ul>` : ''}
      <p class="phase-foot">${supportNote(status)}</p>
    </div>`;
    document.getElementById('modal').classList.remove('hidden');
  }

  cardHtml(card) {
    const gaps = card.unknown
      ? ['<li>Not in Phase yet</li>']
      : card.gaps.map((g) => `<li><span class="phase-kind">${GAP_LABELS[g.kind] || GAP_LABELS.missing}</span>${g.face ? ` (${esc(g.face)})` : ''}: ${esc(g.text || 'part of this card; Phase gives no details')}</li>`);
    return `<li><strong>${esc(card.name)}</strong><ul>${gaps.join('')}</ul></li>`;
  }
}
