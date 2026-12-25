/**
 * Paper and digital games side by side: the paper / digital / all switch above play stats, and the
 * mark a digital game carries. Digital games come from Phase, so with Phase not configured there is
 * no switch and only paper games show.
 */
import { digitalOpponent, gamesOfKind, isDigital } from '../../../shared/playStats.js';
import { phaseEnabled } from './phase.js';

const LABELS = { paper: 'Paper', digital: 'Digital', all: 'All' };

const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Shared by the Games tab and the Play page, and paper again after a reload
let kind = 'paper';

export const gameKind = () => (phaseEnabled() ? kind : 'paper');
export function setGameKind(value) {
  if (value in LABELS) kind = value;
}

export const shownGames = (games) => gamesOfKind(games, gameKind());

/** The switch, or '' while every game is a paper one. Buttons carry data-game-kind. */
export function gameKindSwitch(games) {
  if (!phaseEnabled() || !games.some(isDigital)) return '';
  const count = (k) => gamesOfKind(games, k).length;
  return `<div class="seg game-kinds" role="radiogroup" aria-label="Games to count">${Object.entries(LABELS).map(([id, label]) => `<button type="button" class="seg-btn${id === kind ? ' active' : ''}" role="radio" aria-checked="${id === kind}" data-game-kind="${id}">${label} <span class="muted">${count(id)}</span></button>`).join('')}</div>`;
}

/** The icon after a result that says where the game was logged from. */
export function sourceMark(g) {
  if (g.source === 'counter') return '<i class="ph ph-heartbeat lc-source" title="Logged by the life counter" aria-label="Logged by the life counter"></i>';
  if (!isDigital(g)) return '';
  const who = digitalOpponent(g);
  return `<i class="ph ph-game-controller lc-source" title="Played in Phase" aria-label="Played in Phase"></i>${who ? ` <span class="pl-digital">${escapeHtml(who)}</span>` : ''}`;
}
