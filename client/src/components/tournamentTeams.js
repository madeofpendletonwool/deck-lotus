/**
 * Team drafts on the organizer's page: making the teams, the pods with their matches, and what to do
 * when somebody leaves. The rules are in shared/teams.js.
 */
import { esc } from '../utils/escape.js';
import * as store from '../services/tournamentStore.js';
import { shuffled } from '../../../shared/tournament.js';
import {
  TEAM_ROUNDS, TEAM_SIZE, fillTeams, freeName, holderOf, isDefaultName, isReady, matchesOfPod, playerTable, podRound, podScore, podTeams, seatOf, teamName, toPlay, withoutTeam,
} from '../../../shared/teams.js';
import { foot, openDialog } from './tournamentDialogs.js';
import { matchHtml } from './tournamentMatch.js';
import { RULES, members, scoreHtml } from './teamViews.js';

const newId = () => 1000 + Math.floor(Math.random() * 1e9);
const data = () => store.current().data;

// ---- Before play ----------------------------------------------------------------------------

const nameField = (p) => `<input type="text" class="tn-name" data-field="player" data-id="${p.id}" value="${esc(p.name)}" maxlength="40" aria-label="Name of ${esc(p.name)}">`;

/** Players without a team, and the teams by pod with each one's seat at the table. */
export function teamSetupHtml(t) {
  const out = withoutTeam(t);
  // With two teams, one tap puts someone in. More, or long names, go in the dialog
  const open = t.teams.flatMap((x, i) => (x.seats.length < TEAM_SIZE ? [{ id: x.id, name: teamName(t, i) }] : []));
  if (t.teams.length < 2) open.push({ id: 'new', name: freeName(t.teams) });
  const quick = t.teams.length <= 2 && open.every((x) => x.name.length <= 8) ? open : [];
  const pool = out.map((p) => `<li class="tn-seat">${nameField(p)}
      ${quick.map((x) => `<button type="button" class="btn btn-secondary btn-sm" data-act="to-team" data-id="${p.id}" data-team="${x.id}" aria-label="Put ${esc(p.name)} in ${esc(x.name)}">${esc(x.name)}</button>`).join('')}
      <button type="button" class="btn btn-ghost btn-sm" data-act="move" data-id="${p.id}" aria-label="More for ${esc(p.name)}">${quick.length ? 'More' : 'Place'}</button></li>`).join('');
  const card = (i, side) => {
    const team = t.teams[i];
    if (!team) return '<div class="tn-team empty"><p class="muted">No second team yet.</p></div>';
    const seats = Array.from({ length: TEAM_SIZE }, (_, seat) => {
      const p = team.seats[seat] && t.players.find((x) => x.id === holderOf(team.seats[seat]));
      const no = `<span class="tn-seat-no">${2 * seat + side + 1}</span>`;
      return p ? `<li class="tn-seat">${no}${nameField(p)}<button type="button" class="btn btn-ghost btn-sm" data-act="move" data-id="${p.id}" aria-label="Move ${esc(p.name)}">Move</button></li>`
        : `<li class="tn-seat">${no}<span class="tn-seated muted">free</span></li>`;
    }).join('');
    return `<div class="tn-team"><input type="text" class="tn-team-name" data-field="team" data-id="${team.id}" value="${isDefaultName(team.name) ? '' : esc(team.name)}" placeholder="${isDefaultName(team.name) ? team.name : 'Team name'}" maxlength="30" aria-label="Name of ${esc(teamName(t, i))}"><ol>${seats}</ol></div>`;
  };
  const several = t.teams.length > 2;
  const pods = podTeams(t).map(([a, b], pod) => {
    const rivals = t.teams.map((_, i) => i).filter((i) => i !== a);
    return `<section class="tn-pod-setup">${several ? `<header><h4>Pod ${pod + 1}</h4>${b == null ? '' : `<label><span>${esc(teamName(t, a))} plays</span><select data-field="rival" data-id="${b}">${rivals.map((i) => `<option value="${i}" ${i === b ? 'selected' : ''}>${esc(teamName(t, i))}</option>`).join('')}</select></label>`}</header>` : ''}
      <div class="tn-teams">${card(a, 0)}${card(b, 1)}</div></section>`;
  }).join('');
  return `${out.length ? `<h3 class="tn-sub">Not in a team yet <span class="muted">${out.length}</span></h3><ul class="tn-seats">${pool}</ul>
      ${out.length + t.teams.flatMap((x) => x.seats).length >= TEAM_SIZE * 2 ? `<div class="tn-fill"><button type="button" class="btn btn-primary" data-act="teams-random">Random teams</button>
      <button type="button" class="btn btn-secondary" data-act="teams-listed">Teams in this order</button></div>` : ''}` : ''}
    ${pods}
    ${t.teams.length ? `<p class="an-note">The numbers are the seats at the table, so everybody passes to the other team.</p>
      <button type="button" class="btn btn-ghost btn-sm" data-act="teams-shuffle"><i class="ph ph-shuffle"></i> Shuffle all the teams</button>` : ''}`;
}

/** A judge can look at the teams, but not change them. */
export const teamListHtml = (t) => (t.teams.length ? `<ol class="tn-seats">${t.teams.map((_, i) => `<li class="tn-seat"><span class="tn-seated"><strong>${esc(teamName(t, i))}</strong> ${members(t, i).map((p) => esc(p.name)).join(', ')}</span></li>`).join('')}</ol>` : '');

/** The operations behind the buttons that make teams, and the one that picks who a team plays. */
export function arrange(act, value) {
  const t = data();
  if (act === 'rival') {
    const teams = [...t.teams];
    [teams[value.from], teams[value.to]] = [teams[value.to], teams[value.from]];
    return { type: 'teams', teams };
  }
  if (act === 'teams-shuffle') {
    const empty = { ...t, teams: t.teams.map((x) => ({ ...x, seats: [] })) };
    return { type: 'teams', teams: fillTeams(empty, shuffled(t.players.map((p) => p.id)), newId) };
  }
  const out = withoutTeam(t).map((p) => p.id);
  return { type: 'teams', teams: fillTeams(t, act === 'teams-random' ? shuffled(out) : out, newId) };
}
export const toTeam = (player, team) => ({ type: 'seat', player, team: team === 'new' ? newId() : Number(team) });

/** Where one player goes: another team, somebody's place, out of the team, or off the list. */
export function openMove({ player, apply }) {
  const find = () => data()?.players.find((p) => p.id === player);
  openDialog({
    label: 'Move a player',
    update: () => (find() && data().phase === 'setup' && data().teams ? null : 'close'),
    html: () => {
      const t = data();
      const at = seatOf(t, player);
      const button = (what, id, label, look = 'secondary') => `<button type="button" class="btn btn-${look}" data-do="${what}" data-id="${id}">${label}</button>`;
      const teams = t.teams.map((x, i) => (at?.team === i ? '' : `<section><h3>${esc(teamName(t, i))}</h3><div class="tn-choices">
          ${x.seats.length < TEAM_SIZE ? button('team', x.id, `Put in ${esc(teamName(t, i))}`, 'primary') : members(t, i).map((p) => button('swap', p.id, `${at ? 'Swap with' : 'In place of'} ${esc(p.name)}`)).join('')}</div></section>`)).join('');
      return `<h2>${esc(find().name)}</h2>${teams}
        <section><div class="tn-choices">${button('team', 'new', 'Start another team', 'ghost')}${at ? button('out', '', `Take out of ${esc(teamName(t, at.team))}`, 'ghost') : ''}
          ${button('remove', '', 'Remove from the tournament', 'ghost')}</div></section>
        <div class="tn-share-foot"><span></span><button type="button" class="btn btn-secondary" data-do="close">Cancel</button></div>`;
    },
    act: (what, el) => {
      if (what === 'submit') return false;
      apply({
        team: () => toTeam(player, el.dataset.id), swap: () => ({ type: 'seat', player, swap: Number(el.dataset.id) }),
        out: () => ({ type: 'seat', player, team: null }), remove: () => ({ type: 'remove', player }),
      }[what]());
      return true;
    },
  });
}

// ---- During play ----------------------------------------------------------------------------

/**
 * Each pod with its score and matches. `rounds` holds the round picked for a pod, by its index;
 * without one it follows the pod, and matches of the round after that can begin already show too.
 */
export function podsHtml(t, rounds) {
  const table = playerTable(t);
  const under = new Map(table.map((r) => [r.id, `${r.wins}-${r.losses}-${r.draws}`]));
  const teams = new Map(table.map((r) => [r.id, teamName(t, r.team)]));
  const pods = podTeams(t).map((_, pod) => {
    const matches = matchesOfPod(t, pod);
    const playing = matches.some((m) => toPlay(t, m));
    const now = podRound(t, pod);
    const picked = rounds.get(pod) ?? null;
    const shown = matches.filter((m) => (picked ? m.round === picked : m.other || (playing && (m.round === now ? true : isReady(t, m)))));
    const chips = Array.from({ length: TEAM_ROUNDS }, (_x, i) => i + 1).map((r) => {
      const on = picked ? picked === r : playing && r === now;
      return `<button type="button" class="btn btn-sm ${on ? 'btn-primary' : 'btn-secondary'}" data-act="pod-round" data-pod="${pod}" data-round="${r}" aria-pressed="${on}">Round ${r}</button>`;
    }).join('');
    const decided = podScore(t, pod).winner != null && playing;
    return `<section class="tn-pod">${scoreHtml(t, pod)}
      <div class="tn-pod-rounds" role="group" aria-label="Round">${chips}</div>
      ${decided ? "<p class=\"an-note\">Play on: every match counts in the standings. Someone who'd rather stop concedes, so enter 2-0 for the opponent.</p>" : ''}
      ${shown.length ? `<ul class="tn-matches">${shown.map((m) => matchHtml(t, m, { under, teams, title: m.round === (picked ?? now) && playing ? '' : `Round ${m.round}` })).join('')}</ul>` : ''}
      ${!shown.length && t.phase !== 'done' ? '<p class="muted">All nine results are in. Pick a round to correct one.</p>' : ''}</section>`;
  }).join('');
  return `<div class="tn-pod-list">${pods}</div><p class="an-note">${RULES} Want a winner after all? Play one more game in a drawn match, and correct its score.</p>`;
}

/** What a player's row in the standings offers. */
export function playerAction(t, r) {
  const at = seatOf(t, r.id);
  const rest = t.matches.some((m) => !m.reported && [m.seat_a, m.seat_b].includes(holderOf(t.teams[at.team].seats[at.seat])));
  if (!rest) return '';
  return `<button type="button" class="btn btn-ghost btn-sm" data-act="${r.holds ? 'leaving' : 'back'}" data-id="${r.id}">${!r.holds ? 'Bring back' : r.dropped ? 'Change' : 'Leaving'}</button>`;
}

/** Put someone back who had the seat before. */
export function bringBack(t, id) {
  const at = seatOf(t, id);
  return { type: 'sub', player: holderOf(t.teams[at.team].seats[at.seat]), by: { id } };
}

/** Somebody leaves: with a substitute, or without. Also where either is taken back. */
export function openLeaving({ player = null, apply }) {
  const can = () => {
    const t = data();
    return t.phase !== 'playing' ? [] : t.teams.flatMap((x) => x.seats.map(holderOf)).filter((id) => t.matches.some((m) => !m.reported && [m.seat_a, m.seat_b].includes(id)));
  };
  let picked = player ?? can()[0];
  const choose = player == null;
  const form = openDialog({
    label: 'A player is leaving',
    update: () => (can().includes(picked) ? null : 'close'),
    html: () => {
      const t = data();
      const p = t.players.find((x) => x.id === picked);
      const name = esc(p.name);
      const at = seatOf(t, picked);
      const before = t.players.find((x) => x.id === t.teams[at.team].seats[at.seat].at(-2));
      const n = t.matches.filter((m) => !m.reported && [m.seat_a, m.seat_b].includes(picked)).length;
      const option = (id) => `<option value="${id}" ${id === picked ? 'selected' : ''}>${esc(t.players.find((x) => x.id === id).name)}, ${esc(teamName(t, seatOf(t, id).team))}</option>`;
      return `<h2>${choose ? 'A player is leaving' : `${name} ${p.dropped ? 'left' : 'is leaving'}`}</h2>
        ${choose ? `<select name="player" class="tn-input" aria-label="Who is leaving">${can().map(option).join('')}</select>` : ''}
        <section><h3>Someone takes over</h3>
          <input type="text" name="names" class="tn-input" placeholder="Name of the substitute" autocomplete="off" enterkeyhint="done" maxlength="40" aria-label="Name of the substitute">
          <button type="submit" class="btn btn-primary">Put them in ${name}'s seat</button>
          <p class="muted">They play the ${n === 1 ? 'match' : `${n} matches`} without a result. If ${name} finished one of those, enter its result first.</p></section>
        <section><h3>${p.dropped ? 'Or they came back' : 'Nobody does'}</h3>
          ${p.dropped ? `<button type="button" class="btn btn-secondary" data-do="return">${name} is back</button>`
    : `<button type="button" class="btn btn-secondary" data-do="drop">Give the opponents the ${n === 1 ? 'win' : `${n} wins`}</button>`}</section>
        ${before ? `<section><h3>Or undo the change</h3><button type="button" class="btn btn-secondary" data-do="back">${esc(before.name)} is back</button></section>` : ''}
        <div class="tn-share-foot"><span></span><button type="button" class="btn btn-ghost" data-do="close">Cancel</button></div>`;
    },
    act: (what, el, { elements }) => {
      if (what === 'drop' || what === 'return') apply({ type: 'drop', player: picked, dropped: what === 'drop' });
      if (what === 'back') {
        const at = seatOf(data(), picked);
        apply({ type: 'sub', player: picked, by: { id: data().teams[at.team].seats[at.seat].at(-2) } });
      }
      if (what === 'submit') {
        const name = elements.names.value.replace(/\s+/g, ' ').trim();
        if (!name) { elements.names.focus(); throw new Error('Type a name first'); }
        apply({ type: 'sub', player: picked, by: { id: newId(), name } });
      }
      return true;
    },
  });
  form.addEventListener('change', (e) => {
    if (e.target.name !== 'player') return;
    picked = Number(e.target.value);
    form.redraw();
  });
}
