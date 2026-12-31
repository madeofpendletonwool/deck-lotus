/**
 * A cube vote on the organizer's side (/tournament/event/:id/vote/:vote): who signed up and voted, then the pods
 * to look over and publish, then starting them. The rules are in shared/cubeVote.js, players vote on live.js.
 */
import { esc } from '../utils/escape.js';
import * as store from '../services/tournamentStore.js';
import * as events from '../services/eventStore.js';
import { confirmDialog, showToast } from '../utils/ui.js';
import { busyElsewhere } from '../../../shared/event.js';
import { POINTS_TEXT, changesSince, hasRanked, ideasOf, problemsOf, seatsOf, summaryOf, totalsOf, withoutPod } from '../../../shared/cubeVote.js';
import { nameOfDraft, someNames } from './eventDialogs.js';
import { nameOfVote, openPublished, openRanking, openSeat, openTable, openVote, ordinal, rankingText, wordOf } from './voteDialogs.js';
import { hosts, stateText, timeText } from './tournamentEvent.js';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const voteById = (id) => events.current()?.votes?.find((v) => v.id === id) ?? null;
const nameOf = (id) => events.person(id)?.name ?? 'Someone';
const cubeName = (vote, id) => vote.cubes.find((c) => c.id === id)?.name ?? '';
const playing = (vote) => vote.people.filter((p) => p.playing);
const ranked = (p) => (p.ranks ? hasRanked(p) : p.ranked);
const context = (vote) => ({ cubes: vote.cubes, people: playing(vote) });
const btn = (act, label, look = 'secondary', rest = '') => `<button type="button" class="btn btn-${look}" data-act="${act}" ${rest}>${label}</button>`;

/** The drafts it made: [{ id, title, cube, cubeId, setup, people, d }] */
function podsOf(vote) {
  const drafts = events.drafts();
  return (vote.drafts ?? []).map(({ id }) => drafts.find((d) => d.id === id)).filter(Boolean)
    .map((d) => ({ id: d.id, title: nameOfDraft(d), cube: d.cube?.name ?? 'No cube', cubeId: d.cube?.id, setup: d.data.phase === 'setup', people: d.data.players.map((p) => d.who[p.id]), d }));
}
/** Where a vote is, in a few words. */
function voteState(vote) {
  const all = playing(vote);
  if (vote.state === 'setup') return 'Not open yet';
  if (vote.state === 'open') return `Voting is open. ${all.filter(ranked).length} of ${plural(all.length, 'player')} ranked the cubes`;
  if (vote.state === 'closed') return hosts() ? 'Voting is closed. Look over the pods and publish them' : 'Voting is closed. The organizer is making the pods';
  const waiting = podsOf(vote).filter((p) => p.setup).length;
  return waiting ? `${plural(waiting, 'pod')} ready to start` : 'All pods have started';
}

/** On the event's Drafts tab. The ones that are over go to the end of the page. */
export function votesHtml(over = false) {
  const list = (events.current().votes ?? []).filter((v) => (v.state === 'published' && !podsOf(v).some((p) => p.setup)) === over);
  if (!list.length) return '';
  return `<section class="te-part"><h3>${over ? 'Past cube votes' : 'Cube votes'}</h3><ul class="te-drafts">${list.map((v) => `<li class="te-draft ${over ? '' : 'playing'}"><button type="button" class="te-open cv-card" data-act="vote" data-id="${v.id}">
    <strong>${esc(nameOfVote(v))}</strong><span class="te-facts">${[v.startsAt && esc(timeText(v.startsAt)), plural(v.cubes.length, 'cube')].filter(Boolean).join(' · ')}</span><span class="te-state"><b>${voteState(v)}</b></span></button></li>`).join('')}</ul></section>`;
}

// ---- The page -------------------------------------------------------------------------------

export function voteHtml(id) {
  const vote = voteById(id);
  const event = events.current();
  const host = hosts();
  const back = `<nav class="te-bar" aria-label="Event">${btn('event', `<i class="ph ph-caret-left"></i> ${esc(event.name)}`, 'secondary btn-sm')}</nav>`;
  if (!vote) return `${back}<div class="grid-message"><h3>This cube vote was deleted</h3></div>`;
  const item = (act, label) => btn(act, label, 'ghost');
  const started = podsOf(vote).some((p) => !p.setup);
  const more = !host ? '' : `<details class="tn-more"><summary class="btn btn-ghost">More</summary><div class="tn-more-items">
    ${item('vote-edit', vote.state === 'published' ? 'Name and time' : 'Change the cubes and settings')}
    ${vote.state === 'closed' ? item('vote-open', 'Let players vote again') : ''}
    ${vote.state === 'published' && !started ? item('vote-back', 'Take the pods back') : ''}
    ${item('vote-delete', 'Delete the cube vote')}</div></details>`;
  return `${back}<div class="page-header tn-header"><h2>${esc(nameOfVote(vote))}</h2>
      <span class="tn-save" role="status">${events.isOffline() ? '<i class="ph ph-cloud-slash"></i> No connection. This page needs one to change anything' : ''}</span>
      ${host ? `<div class="tn-header-actions">${btn('share-event', `<i class="ph ph-qr-code btn-icon"></i> Share${event.shared ? '<span class="tn-on">on</span>' : ''}`, event.shared ? 'secondary' : 'ghost')}${more}</div>` : ''}</div>
    <p class="cv-state">${voteState(vote)}.${vote.startsAt ? ` Starts ${esc(timeText(vote.startsAt))}.` : ''}</p>
    ${host && !event.shared && vote.state !== 'closed' ? `<div class="tn-notice"><strong>${vote.state === 'published' ? "Players can't see their pod on their phone" : "Players can't vote on their phone yet"}</strong><p>The event's link is off. Turn it on, and they scan one code.</p>${btn('share-event', 'Turn on the link', 'primary btn-sm')}</div>` : ''}
    ${vote.state === 'published' ? publishedHtml(vote) : vote.state === 'closed' && host ? stagingHtml(vote) : votersHtml(vote)}
    ${host ? totalsHtml(vote) : ''}`;
}

/** Everyone who is signed up, and the rest of the event's list to tap. */
function votersHtml(vote) {
  const host = hosts();
  const busy = busyElsewhere(events.drafts());
  const all = [...playing(vote)].sort((a, b) => ranked(a) - ranked(b) || nameOf(a.id).localeCompare(nameOf(b.id)));
  const waiting = all.filter((p) => !ranked(p)).length;
  const on = new Set(all.map((p) => p.id));
  const rest = events.current().players.filter((p) => !p.gone && !on.has(p.id)).sort((a, b) => a.name.localeCompare(b.name));
  const rows = all.map((p) => `<li><span class="name">${esc(nameOf(p.id))}<small>${ranked(p) ? (p.ranks ? esc(rankingText(vote, p)) : 'ranked the cubes') : 'no ranking yet, so any cube is fine'}${busy.has(p.id) ? `<br><span class="tn-warn">still playing in ${esc(nameOfDraft(busy.get(p.id)))}</span>` : ''}</small></span>
    <button type="button" class="btn btn-ghost btn-sm" data-act="vote-ranking" data-id="${p.id}">Edit</button></li>`).join('');
  return `${host && vote.state !== 'closed' ? `<div class="tn-actions cv-main">${vote.state === 'setup' ? btn('vote-open', 'Open voting', 'primary') : btn('vote-close', 'Close voting and make pods', 'primary', all.length < 2 ? 'disabled' : '')}
      ${vote.state === 'open' && waiting && all.length > 1 ? `<span class="muted">${waiting} ${waiting === 1 ? "hasn't" : "haven't"} ranked anything. They're put wherever it fits.</span>` : ''}</div>` : ''}
    <section class="te-part"><h3>Signed up <span class="muted">${all.length}</span></h3>
      <form class="tn-add tn-waiting" data-form="vote-people"><input type="text" class="tn-input" name="names" placeholder="Add someone new" autocomplete="off" enterkeyhint="done" aria-label="Players to add"><button type="submit" class="btn btn-secondary">Add</button></form>
      ${rest.length ? `<div class="te-pick"><h4>From the event's list ${rest.length > 1 ? btn('vote-all', `Add all ${rest.length}`, 'ghost btn-sm') : ''}</h4><div class="te-names">${rest.map((p) => btn('vote-in', esc(p.name), 'secondary btn-sm', `data-id="${p.id}"`)).join('')}</div></div>` : ''}
      ${rows ? `<ul class="tn-people te-people">${rows}</ul>` : '<p class="muted">Nobody yet. Players sign up by voting on their phone.</p>'}</section>`;
}

// ---- Making the pods ----

const podLabel = (vote) => (pod) => `Pod ${vote.staging.pods.findIndex((p) => p.id === pod.id) + 1}, ${cubeName(vote, pod.cube)}`;

function stagingHtml(vote) {
  const { staging } = vote;
  const ctx = context(vote);
  const sum = summaryOf(staging, ctx);
  const changed = changesSince(staging, ctx);
  const waiting = withoutPod(staging, ctx);
  const names = (list) => esc(someNames(list.map(nameOf)));
  const count = (list, text, warn = false) => (list?.length ? `<li class="${warn ? 'warn' : ''}"><strong>${list.length}</strong> ${text}${warn ? `<small>${names(list)}</small>` : ''}</li>` : '');
  const busy = busyElsewhere(events.drafts());
  const twice = staging.pods.flatMap((p) => p.people).filter((id) => busy.has(id));
  const what = changed && [
    changed.joined.length && `${names(changed.joined)} signed up`, changed.left.length && `${names(changed.left)} ${changed.left.length === 1 ? "isn't" : "aren't"} playing any more`,
    changed.voted.length && `${names(changed.voted)} changed ${changed.voted.length === 1 ? 'their ranking' : 'their rankings'}`, changed.cubes && 'the choice of cubes changed',
  ].filter(Boolean);
  const pods = staging.pods.filter((p) => p.people.length).length;
  const problems = problemsOf(staging, ctx);
  return `${what ? `<div class="tn-notice" role="status"><strong>Something changed since these pods were made</strong><ul>${what.map((w) => `<li>${w}</li>`).join('')}</ul>
      <div class="cv-fix">${changed.joined.length || changed.left.length ? btn('pods-fit', 'Only fit that in', 'secondary btn-sm') : ''}${btn('pods-suggest', 'Make new pods', 'secondary btn-sm')}</div></div>` : ''}
    ${problems.length ? `<div class="tn-notice"><strong>Not quite as it should be</strong><ul>${problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></div>` : ''}
    ${twice.length ? `<div class="tn-notice"><strong>Still playing in another draft</strong><p>${names(twice)}</p></div>` : ''}
    ${staging.pods.length ? `<ul class="cv-sum" aria-label="How it turns out">${count(sum.places[0], 'first choice')}${count(sum.places[1], 'second choice')}${count(sum.places.slice(2).flat(), 'lower choice')}${count(sum.any, 'ranked nothing')}${count(sum.unranked, "at a cube they didn't rank", true)}${count(sum.avoid, 'at a cube they avoid', true)}</ul>` : ''}
    <div class="tn-actions cv-main">${btn('pods-publish', pods ? `Publish ${pods === 1 ? 'the pod' : `the ${pods} pods`}` : 'Publish the pods', 'primary', pods ? '' : 'disabled')}
      ${btn('pods-suggest', 'Suggest again')}${btn('pods-add', 'Add a table')}${vote.undos ? btn('pods-undo', 'Undo', 'ghost') : ''}</div>
    <p class="an-note cv-hint">Only organizers see this. Tap a player to move or swap them.</p>
    ${ideasHtml(vote, ctx)}
    ${waiting.length ? `<section class="te-part"><h3>No table yet <span class="muted">${waiting.length}</span></h3><div class="te-names cv-waiting">${waiting.map((id) => btn('pods-person', esc(nameOf(id)), 'secondary btn-sm', `data-id="${id}"`)).join('')}</div></section>` : ''}
    <ul class="cv-pods">${staging.pods.map((pod, i) => podHtml(vote, pod, i, ctx)).join('')}</ul>
    <details class="cv-signed"><summary class="btn btn-ghost">Who is signed up (${playing(vote).length})</summary>${votersHtml(vote)}</details>`;
}

const tone = (c) => (c.kind === 'ranked' ? (c.place === 1 ? 'first' : '') : c.kind === 'any' ? '' : c.kind);
function podHtml(vote, pod, i, ctx) {
  const seats = seatsOf(vote.staging, ctx);
  const item = (act, label) => btn(act, label, 'ghost', `data-id="${pod.id}"`);
  return `<li class="cv-pod ${pod.locked ? 'locked' : ''}"><header><div><h3>Pod ${i + 1}</h3><p>${esc(cubeName(vote, pod.cube))}</p></div><span class="cv-size">${plural(pod.people.filter((id) => seats.has(id)).length, 'player')}${pod.locked ? '<em class="te-tag">Locked</em>' : ''}</span></header>
    ${pod.people.length ? `<ol>${pod.people.map((id) => {
    const c = seats.get(id);
    return `<li><button type="button" data-act="pods-person" data-id="${id}" class="${c ? tone(c) : 'gone'}"><span>${esc(nameOf(id))}</span><small>${vote.staging.kept.includes(id) ? 'stays, ' : ''}${c ? wordOf(c) : 'not playing'}</small></button></li>`;
  }).join('')}</ol>` : '<p class="muted">Nobody here yet. Tap a player elsewhere to move them, or remove the table.</p>'}
    <details class="tn-more cv-pod-${pod.id}"><summary class="btn btn-ghost btn-sm">Change this pod</summary><div class="tn-more-items">
      ${item('pod-lock', pod.locked ? 'Unlock' : 'Lock: leave it as it is')}${item('pod-cube', 'Another cube')}${item('pod-remove', 'Remove the table')}</div></details></li>`;
}

function ideasHtml(vote, ctx) {
  const ideas = ideasOf(vote.staging, ctx);
  if (!ideas.length) return '';
  const label = podLabel(vote);
  const pod = (id) => esc(label(vote.staging.pods.find((p) => p.id === id)));
  const cube = (c) => ({ ranked: `their ${wordOf(c)}`, avoid: 'a cube they avoid', unranked: "a cube they didn't rank" })[c.kind];
  const who = (w) => `${esc(nameOf(w.id))} ${w.to.kind === 'any' ? 'ranked nothing' : `gets ${cube(w.to)}${w.from.cost === w.to.cost ? ' either way' : ` instead of ${cube(w.from)}`}`}.`;
  return `<section class="te-part"><h3>Worth changing</h3><ul class="cv-ideas">${ideas.map(({ op, who: people }) => `<li><div><strong>${op.type === 'swap' ? `Swap ${esc(nameOf(op.a))} and ${esc(nameOf(op.b))}` : `Move ${esc(nameOf(op.person))} to ${pod(op.to)}`}</strong><span>${people.map(who).join(' ')}</span></div>
    ${btn('pods-idea', op.type === 'swap' ? 'Swap' : 'Move', 'secondary btn-sm', `data-op="${esc(JSON.stringify(op))}"`)}</li>`).join('')}</ul></section>`;
}

// ---- Published ----

function publishedHtml(vote) {
  const host = hosts();
  const pods = podsOf(vote);
  const waiting = pods.filter((p) => p.setup);
  const sat = new Set(pods.flatMap((p) => p.people));
  const left = playing(vote).filter((p) => !sat.has(p.id));
  return `${waiting.length ? `<div class="tn-actions cv-main">${btn('vote-start', waiting.length === 1 ? 'Start round 1' : `Start round 1 in ${waiting.length === pods.length ? 'all' : 'the other'} ${waiting.length} pods`, 'primary')}
      <span class="muted">When the drafting is done. Players see their cube, pod and seat on their phone.</span></div>` : ''}
    ${left.length && host ? `<section class="te-part"><h3>In no pod <span class="muted">${left.length}</span></h3><div class="te-names">${left.map((p) => btn('vote-seat', esc(nameOf(p.id)), 'secondary btn-sm', `data-id="${p.id}"`)).join('')}</div></section>` : ''}
    <ul class="cv-pods">${pods.map((p) => `<li class="cv-pod"><header><div><h3>${esc(p.title)}</h3><p>${esc(p.cube)}</p></div><span class="cv-size">${plural(p.people.length, 'player')}</span></header>
      <ol>${p.people.map((id, i) => `<li>${host && p.setup ? `<button type="button" data-act="vote-seat" data-id="${id}">` : '<div>'}<span>${esc(nameOf(id))}</span><small>seat ${i + 1}</small>${host && p.setup ? '</button>' : '</div>'}</li>`).join('')}</ol>
      <footer>${btn('draft', p.setup ? 'Open' : `Open (${esc(stateText(p.d.data))})`, 'secondary btn-sm', `data-id="${p.id}"`)}${p.setup && waiting.length > 1 ? btn('vote-start', 'Start this one', 'ghost btn-sm', `data-id="${p.id}"`) : ''}</footer></li>`).join('')}</ul>
    ${host && waiting.length ? `<form class="tn-add tn-waiting" data-form="vote-people"><input type="text" class="tn-input" name="names" placeholder="Someone who came late" autocomplete="off" enterkeyhint="done" aria-label="Players to add"><button type="submit" class="btn btn-secondary">Add</button></form>` : ''}`;
}

// ---- What they think of the cubes ----

function totalsHtml(vote) {
  const { voters, rows } = totalsOf(vote);
  if (!voters) return '';
  const deep = Math.min(3, vote.cubes.length);
  return `<section class="te-part cv-totals"><h3>What players think of the cubes</h3><div class="tn-scroll"><table class="tn-standings"><thead><tr><th scope="col">Cube</th><th class="num" scope="col">Score</th>${Array.from({ length: deep }, (_, i) => `<th class="num" scope="col">${ordinal(i + 1)}</th>`).join('')}${vote.cubes.length > 3 ? '<th class="num" scope="col">Lower</th>' : ''}<th class="num" scope="col">Avoid</th></tr></thead>
    <tbody>${rows.map((r) => `<tr><th scope="row">${esc(r.name)}</th><td class="num"><strong>${r.score.toFixed(1)}</strong></td>${r.places.slice(0, deep).map((n) => `<td class="num">${n || '·'}</td>`).join('')}${vote.cubes.length > 3 ? `<td class="num">${r.places.slice(3).reduce((a, b) => a + b, 0) || '·'}</td>` : ''}<td class="num">${r.avoids || '·'}</td></tr>`).join('')}</tbody></table></div>
    <p class="an-note">${plural(voters, 'player')} ranked something. ${POINTS_TEXT}</p></section>`;
}

// ---- Input ----------------------------------------------------------------------------------

/** Handles a button of a vote. `page`: { render, openVote(id), openEvent() }. False if it isn't one. */
export async function onVoteClick(act, el, id, page) {
  if (act === 'new-vote') { await openVote({ done: async (made) => { page.openVote(made); if (!events.current().shared) await page.share(); } }); return true; }
  const vote = voteById(id);
  if (!vote || !/^(vote|pod)s?-/.test(act)) return false;
  const { render } = page;
  const target = Number(el.dataset.id);
  const path = `/votes/${vote.id}`;
  /** The pods as this page shows them, changed. If somebody else was first, show how they are now. */
  const send = async (where, method, body) => {
    try {
      return await events.change(where, method, body);
    } catch (error) {
      if (error.status === 409) await events.pull();
      render();
      throw error;
    }
  };
  const pods = async (op) => { await send(`${path}/pods`, 'POST', { ...op, rev: vote.podsRev }); render(); };
  switch (act) {
    case 'vote-edit': await openVote({ vote, done: render }); return true;
    case 'vote-open': await send(path, 'PUT', { state: 'open' }); break;
    case 'vote-close': await send(path, 'PUT', { state: 'closed' }); render(); window.scrollTo(0, 0); return true;
    case 'vote-delete':
      if (!(await confirmDialog({ title: `Delete ${nameOfVote(vote)}?`, message: vote.state === 'published' ? 'The drafts made from it stay, with all their results. The rankings go.' : 'The rankings go with it, and so do the pods you made.', confirmText: 'Delete', danger: true }))) return true;
      await events.change(path, 'DELETE');
      await page.openEvent();
      return true;
    case 'vote-ranking': openRanking({ vote, id: target, done: render }); return true;
    case 'vote-in': await send(`${path}/people`, 'POST', { people: [target] }); break;
    case 'vote-all': {
      const on = new Set(playing(vote).map((p) => p.id));
      await send(`${path}/people`, 'POST', { people: events.current().players.filter((p) => !p.gone && !on.has(p.id)).map((p) => p.id) });
      break;
    }
    case 'pods-suggest': await pods({ type: 'suggest' }); return true;
    case 'pods-fit': await pods({ type: 'fit' }); return true;
    case 'pods-undo': await pods({ type: 'undo' }); return true;
    case 'pods-idea': await pods(JSON.parse(el.dataset.op)); return true;
    case 'pods-add': openTable({ vote, podName: podLabel(vote), act: pods }); return true;
    case 'pods-person': openSeat({ vote, id: target, podName: podLabel(vote), act: pods, done: render }); return true;
    case 'pod-lock': await pods({ type: 'lock', pod: target, on: !vote.staging.pods.find((p) => p.id === target).locked }); return true;
    case 'pod-cube': openTable({ vote, pod: vote.staging.pods.find((p) => p.id === target), podName: podLabel(vote), act: pods }); return true;
    case 'pod-remove': await pods({ type: 'remove', pod: target }); return true;
    case 'pods-publish': {
      const missing = withoutPod(vote.staging, context(vote));
      if (missing.length && !(await confirmDialog({ title: `${plural(missing.length, 'player')} without a table`, message: `${someNames(missing.map(nameOf))} won't be in a pod. You can still put them in one before it starts.`, confirmText: 'Publish anyway' }))) return true;
      await send(`${path}/publish`, 'POST', { rev: vote.podsRev });
      render();
      window.scrollTo(0, 0);
      return true;
    }
    case 'vote-back':
      if (!(await confirmDialog({ title: 'Take the pods back?', message: 'Players stop seeing them, and you can change them again. What you moved since is kept.', confirmText: 'Take them back' }))) return true;
      await send(`${path}/publish`, 'DELETE');
      break;
    case 'vote-seat': openPublished({ vote, id: target, pods: podsOf(vote), done: render }); return true;
    case 'vote-start': {
      const starting = podsOf(vote).filter((p) => p.setup && (!target || p.id === target));
      const busy = busyElsewhere(events.drafts());
      const twice = starting.flatMap((p) => p.people).filter((x) => busy.has(x));
      if (twice.length && !(await confirmDialog({ title: `${twice.length === 1 ? `${nameOf(twice[0])} is` : `${twice.length} players are`} still playing`, message: `${someNames(twice.map(nameOf))} still ${twice.length === 1 ? 'has' : 'have'} matches in another draft, and can't be at two tables at once.`, confirmText: 'Start anyway' }))) return true;
      const { failed } = await send(`${path}/start`, 'POST', { day: new Date().toLocaleDateString('sv'), ...(target && { drafts: [target] }) });
      await store.pull();
      if (failed.length) showToast(`${failed[0].name} didn't start: ${failed[0].error}`, 'error', 6000);
      break;
    }
    default: return false;
  }
  render();
  return true;
}

export async function onVoteSubmit(form, id, render) {
  const names = form.elements.names.value.split(/[,;\n]/).map((n) => n.trim()).filter(Boolean);
  if (!names.length) return;
  await events.change(`/votes/${id}/people`, 'POST', { names });
  form.elements.names.value = '';
  render();
  document.querySelector('#tournament-page [name="names"]')?.focus();
}
