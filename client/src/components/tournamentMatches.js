/**
 * "My matches": this account's own matches in every tournament where it's linked to a player, with the
 * record and a search. Drawn inside the Tournament page.
 */
import { esc } from '../utils/escape.js';
import api from '../services/api.js';
import * as store from '../services/tournamentStore.js';
import { confirmDialog } from '../utils/ui.js';
import { PLAYED, recordOf } from '../../../shared/tournamentHistory.js';
import { placeText } from './tournamentViews.js';

let history = null; // { record, tournaments }
let decks = [];
let search = '';

/** Fetch it. Decks are only for the menu, so it works without them. */
export async function loadMatches() {
  [history, decks] = await Promise.all([store.matches(), api.getDecks().then((r) => r.decks ?? r).catch(() => [])]);
  return history;
}

/** The tournaments with the matches the search leaves: all of one that is named, or those against someone. */
function found() {
  const q = search.trim().toLowerCase();
  if (!q) return history.tournaments;
  return history.tournaments.map((t) => ([t.name, t.event, t.deck?.name].some((x) => x?.toLowerCase().includes(q)) ? t
    : { ...t, matches: t.matches.filter((m) => m.opponent?.toLowerCase().includes(q)) })).filter((t) => t.matches.length);
}

const score = (s) => (s ? ` ${s[0]}-${s[1]}` : '');
/** 'Team A won the pod 5-4 against Team B', as far as it's known. */
function teamText({ name, against, score: s, result }) {
  const how = { win: 'won the pod', loss: 'lost the pod', draw: 'drew the pod' }[result];
  return `${esc(name)} ${how ?? 'is at'}${s ? ` ${s.join('-')}` : ''}${against ? ` against ${esc(against)}` : ''}`;
}
const words = (m) => ({
  win: `Won${score(m.score)}`, loss: `Lost${score(m.score)}`, draw: `Draw${score(m.score)}`, bye: 'Bye', walkover: 'They had dropped out',
  left: 'You had dropped out', disputed: 'Being settled',
}[m.result] ?? 'No result yet');

function eventHtml(t) {
  const r = recordOf(t.matches);
  const date = t.date ? new Date(`${t.date.replace(' ', 'T')}Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  const facts = [t.event && esc(t.event), date, `as ${esc(t.player)}`, t.place ? `${placeText(t.place)} of ${t.players}` : t.phase === 'done' ? '' : 'not finished', t.team ? teamText(t.team) : ''].filter(Boolean).join(' · ');
  return `<section class="mt-event"><header><div><h3>${esc(t.name || 'Tournament')}</h3><p>${facts}</p></div><strong>${r.win}-${r.loss}-${r.draw}</strong></header>
    ${t.matches.length ? `<ul>${t.matches.map((m) => `<li class="${m.result ?? ''}"><span class="stage">${esc(m.stage)}</span><span class="who">${m.opponent ? esc(m.opponent) : ''}</span><span class="how">${words(m)}</span></li>`).join('')}</ul>` : '<p class="muted">No matches yet.</p>'}
    ${t.deleted ? "<p class=\"muted\">The tournament was deleted. This is your own copy.</p>" : ''}
    <div class="mt-foot">${decks.length || t.deck ? `<label><span>Deck</span><select data-deck="${t.key}"><option value="">Not noted</option>${decks.map((d) => `<option value="${d.id}" ${t.deck?.id === d.id ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select></label>` : ''}
      <button type="button" class="btn btn-ghost btn-sm" data-act="forget" data-key="${t.key}">Remove</button></div></section>`;
}

function resultsHtml() {
  const list = found();
  const matches = list.flatMap((t) => t.matches);
  const r = recordOf(matches);
  const played = r.win + r.loss + r.draw;
  const others = matches.some((m) => m.result && !PLAYED.includes(m.result) && m.result !== 'disputed');
  return `<div class="mt-record"><strong>${r.win}-${r.loss}-${r.draw}</strong><span>${played ? `${Math.round((r.win / played) * 100)}% won of ${played} ${played === 1 ? 'match' : 'matches'}` : 'No matches played'}${search.trim() ? `, for "${esc(search.trim())}"` : ''}</span></div>
    ${list.length ? list.map(eventHtml).join('') : '<p class="muted">Nothing found.</p>'}
    ${others ? "<p class=\"an-note\">Byes, and matches where someone had dropped out, aren't counted in the record.</p>" : ''}${decks.length ? '<p class="an-note">Only you can see which deck you played.</p>' : ''}`;
}

export function matchesHtml() {
  if (!history.tournaments.length) {
    return `<div class="grid-message"><i class="ph ph-sword"></i><h3>No matches yet</h3>
      <p>Playing in someone's tournament? Open its link or scan its code while you're signed in here, pick your name, and tap "Add to my matches". Your results show up here by themselves.</p></div>`;
  }
  return `<div class="mt"><input type="search" class="mt-search" value="${esc(search)}" placeholder="Search opponents, tournaments, decks" aria-label="Search my matches"><div class="mt-results">${resultsHtml()}</div></div>`;
}

/** Bring only the results up to date, so the search box keeps its focus. */
export function searchMatches(input) {
  search = input.value;
  input.closest('.mt').querySelector('.mt-results').innerHTML = resultsHtml();
}

export async function pickDeck(select) {
  history = await store.setPlayedDeck(select.dataset.deck, select.value ? Number(select.value) : null);
}

export async function forgetMatches(key) {
  const t = history.tournaments.find((x) => x.key === key);
  const message = t.deleted ? 'The tournament was deleted, so this is the only copy of your matches.' : t.shared ? `Your account is no longer linked to ${t.player} at ${t.event}, so its other drafts go too. The event itself doesn't change.`
    : `Your account is no longer linked to ${t.player}. The tournament itself doesn't change.`;
  if (!(await confirmDialog({ title: `Remove ${t.name || 'this tournament'} from your matches?`, message, confirmText: 'Remove', danger: true }))) return;
  history = await store.forgetMatches(key);
}
