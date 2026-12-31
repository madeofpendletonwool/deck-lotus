/**
 * The public page (/t/<token>) of a tournament, or of an event with several drafts, for players without an account: which table they're at,
 * the clock, pairings, standings and seats, and their own result when the organizer allows it. It is
 * a page of its own, without the app, so it loads fast on a venue's wifi.
 *
 * It asks the server every few seconds, and at once when the phone wakes up.
 *
 * `page` is what the server sent, `live` the tournament being drawn and `self` this player's id in it. On a
 * tournament's page those are the same thing; on an event's, use() goes from draft to draft and the phone's name is
 * a person on the event's list. An event can also ask which cubes somebody wants to play (Cube votes, below).
 */
import { esc } from './utils/escape.js';
import {
  bracketHtml, championHtml, idleDrawing, overallHtml, placeText, placesHtml, redraw, seatingHtml, showClock, standingsHtml,
} from './components/tournamentViews.js';
import { bracketOf } from '../../shared/bracket.js';
import { RULES, members, pods, scoreHtml, teamStandingsHtml } from './components/teamViews.js';
import {
  listNames,
  canStillReport, countedScore, holderOf, isReady, isTeam, matchesOfPod, podRound, podScore, seatOf, teamName, toPlay, walkover,
} from '../../shared/teams.js';
import {
  RESULTS, SHORT_RESULTS, hasClock, inBracket, matchName, placesOf, roundName, sameScore, scoreOf, table, untimedOf, winnerOf,
} from '../../shared/tournament.js';
import { overallStandings, scheduleOf, stillPlaying } from '../../shared/event.js';
import { rankingHtml, tapAvoid, tapRank } from './components/rankViews.js';
import './styles/tournament.css';

const POLL_MS = 4000;
const SLOW_POLL_MS = 20000; // once it's over
const TIMEOUT_MS = 8000;
const tabsOf = (t) => [['me', 'You'], ['round', isTeam(t) ? 'Matches' : t.playoff || t.format === 'single' ? 'Bracket' : 'Pairings'],
  ['standings', t.format === 'single' ? 'Players' : 'Standings'], ['seating', 'Seating']];

const token = window.location.pathname.split('/')[2] || '';
const root = document.getElementById('live');
const whenIdle = idleDrawing(root);
const randomId = (bytes) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');

let page = null; // what the server sent last
let live = null;
let self = null;
let skew = 0; // the server's clock minus this phone's
let problem = null; // 'gone' | 'offline'
let fails = 0;
let lastHeard = 0;
let timer = null;
let asking = null; // the update being fetched, to stop it
let line = Promise.resolve(); // one request at a time, so an old answer can't undo a new one
let tab = 'me';
let shownRound = null; // null: the current one
let changing = null; // entering a score where there already is one: which match (keyOf)
let link = null; // when signed in to Deck Lotus here: { account, player: the name it is linked to | null }
let linkError = '';
let message = ''; // about this phone's name or result, until the next tap
let messageAt = null; // the draft it is about, on an event's page
let opened = null; // the draft that is looked at on an event's page

/** Kept on the phone: { secret, player, claimed: the server knows, pending: a result not sent yet, votes: { [vote id]: a ranking not sent yet } } */
const KEY = `live:${token}`;
let me = { secret: randomId(16), player: null, claimed: false, pending: null, votes: {} };
let first = true; // nothing kept for this link yet
try {
  first = !localStorage.getItem(KEY);
  me = { ...me, ...JSON.parse(localStorage.getItem(KEY)) };
} catch {
  // Nothing kept, or storage is off
}
function keep(changes) {
  me = { ...me, ...changes, seen: Date.now() };
  try {
    localStorage.setItem(KEY, JSON.stringify(me));
  } catch {
    // Private browsing: it lasts until the page closes
  }
}

/** Draw this tournament from here on: the page's own, or one of an event's drafts. */
function use(t) {
  live = page.event ? { ...t, reporting: page.reporting } : t;
  if (page.event) self = Number(Object.keys(t.who).find((id) => t.who[id] === me.player) ?? 0) || null;
  else self = me.player;
}
const everyone = () => (page.event ? page.people.filter((p) => !p.gone) : page.players);
const personName = (id) => (page.event ? page.people : page.players).find((p) => p.id === id)?.name ?? '';
/** An event's drafts that this phone's player is in. */
const myDrafts = () => page.drafts.filter((d) => Object.values(d.who).includes(me.player));
const titleOf = (d) => esc(d.name || 'Draft');
const say = (text, draft = null) => { message = text; messageAt = draft; };
/** What there is to say about the tournament being drawn. */
const said = () => (message && (messageAt == null || messageAt === live.id) ? message : '');

const now = () => Date.now() + skew;
const nameOf = (id) => live.players.find((p) => p.id === id)?.name ?? '';
const plays = (m) => [m.seat_a, m.seat_b].includes(self);
const rivalOf = (m) => (m.seat_a === self ? m.seat_b : m.seat_a);
const keyOf = (m) => `${m.round}:${rivalOf(m)}${page.event ? `:${live.id}` : ''}`;
/** This round's match. In the bracket, the furthest one this player got to. In a team draft, their next one. */
const myMatch = () => (isTeam(live) ? live.matches.find((m) => plays(m) && toPlay(live, m)) : live.playoff ? live.matches.filter((m) => inBracket(live, m.round) && plays(m)).at(-1)
  : live.matches.find((m) => m.round === live.round && plays(m)));
/** The same for all of an event's drafts together, or for the one tournament. */
function turns() {
  if (!page.event) { use(page); return myTurn(); }
  return myDrafts().filter((d) => d.phase === 'playing' || isNewPod(d)).map((d) => { use(d); return `${d.id}/${myTurn()}`; }).join();
}
/** What this phone is waiting for: it changes when there's somebody new to play. */
const myTurn = () => {
  if (isTeam(live)) return `${live.phase}:${myMatch() ? keyOf(myMatch()) : ''}`;
  const m = live.playoff && myMatch();
  return m ? `${m.round}:${m.seat_a}:${m.seat_b}` : live.round;
};
const mySide = (m) => (m.seat_a === self ? 'a' : 'b');
/** A match's score with this player's wins first, or the other way around. */
const turn = (m, s) => (s && mySide(m) === 'b' ? [s[1], s[0], s[2]] : s);

// ---- Talking to the server ------------------------------------------------------------------

/** Give up on the update being fetched: something better is about to be asked. */
function interrupt() {
  if (!asking) return;
  asking.cut = true;
  asking.stop.abort();
}

function ask(path, method, body) {
  if (method) interrupt();
  const answer = line.then(() => send(path, method, body));
  line = answer.catch(() => {});
  return answer;
}

async function send(path = '', method = 'GET', body = undefined) {
  const stop = new AbortController();
  const mine = { stop };
  if (method === 'GET') asking = mine;
  const late = setTimeout(() => stop.abort(), TIMEOUT_MS);
  const started = Date.now();
  try {
    const res = await fetch(`/api/live/${token}${path}`, {
      method, cache: 'no-store', signal: stop.signal, body: body && JSON.stringify(body),
      headers: { 'X-Phone-Secret': me.secret, ...(body && { 'Content-Type': 'application/json' }) },
    });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status, gone: data.gone });
    const ended = Date.now();
    if (ended - started < 4000) skew = data.now - Math.round((started + ended) / 2);
    fails = 0;
    problem = null;
    lastHeard = ended;
    return data;
  } catch (error) {
    throw mine.cut ? Object.assign(new Error('Interrupted'), { cut: true }) : error;
  } finally {
    clearTimeout(late);
    if (asking === mine) asking = null;
  }
}

/** An event's answer leaves out the drafts this phone has already. */
function whole(data) {
  if (!data.event || !page) return data;
  return { ...data, drafts: data.drafts.map((d) => (d.same ? { ...page.drafts.find((x) => x.id === d.id), ...d } : d)) };
}

/** Take in what the server sent, and draw it if anything changed. */
function hear(data) {
  if (data.same) {
    if (page && data.mine) page.mine = data.mine;
    return;
  }
  const before = page && turns();
  page = whole(data);
  if (me.player != null && !personName(me.player)) keep({ player: null, claimed: false, pending: null, votes: {} });
  if (takesNames() && me.claimed && page.you !== me.player) {
    say(`The organizer freed the name ${personName(me.player)}. Pick yours.`);
    keep({ player: null, claimed: false, pending: null, votes: {} });
  }
  const after = turns();
  if (before != null && before !== after && me.player != null) {
    shownRound = null;
    changing = null;
    say('');
    if (after) navigator.vibrate?.(200);
  }
}

/** This phone may have picked its name on another page of the same people: a draft's own link, or the event's. */
async function recognize() {
  first = false;
  if (!takesNames() || page.you != null || me.player != null) return;
  const others = [];
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith('live:') && key !== KEY) others.push(JSON.parse(localStorage.getItem(key)));
  } catch {
    // Storage is off
  }
  const mine = me.secret;
  for (const { secret } of others.filter((x) => x?.claimed && x.secret).sort((x, y) => (y.seen ?? 0) - (x.seen ?? 0)).slice(0, 4)) {
    me.secret = secret;
    const { you } = await ask(`?v=${encodeURIComponent(page.v)}`);
    if (you != null) {
      keep({ player: you, claimed: true, taken: null });
      return;
    }
  }
  me.secret = mine;
}

/** Does the server want to know which name this phone goes by? To report results, or to vote on cubes. */
const takesNames = () => page.names ?? page.reporting;
/** Tell it, once it does. */
async function claim() {
  try {
    hear(await ask('/me' + known(), 'PUT', { player: me.player }));
    keep({ claimed: true, taken: null });
    say('');
  } catch (error) {
    if (!error.status || error.status >= 429) throw error;
    keep({ claimed: false, taken: me.player });
  }
}
/** The version this phone has, so an event only sends what is new. */
const known = () => (page ? `?v=${encodeURIComponent(page.v)}` : '');

async function sendResult() {
  const { pending } = me;
  try {
    hear(await ask('/results' + known(), 'POST', pending));
    say('');
  } catch (error) {
    if (error.gone || !error.status || error.status >= 429) throw error;
    say(error.message, pending.draft ?? null);
  }
  if (me.pending === pending) keep({ pending: null });
}

async function poll() {
  clearTimeout(timer);
  if (asking || problem === 'gone') return;
  const seen = () => JSON.stringify([page?.v, page?.mine, problem, message, me]);
  const before = seen();
  try {
    hear(await ask(known()));
    if (first) await recognize();
    if (takesNames() && me.player != null && !me.claimed && me.taken !== me.player) await claim();
    if (me.pending) await sendResult();
    if (!voteTimer) await sendVotes();
  } catch (error) {
    if (error.gone) {
      problem = 'gone';
      page = null;
    } else if (!error.cut) {
      fails++;
      if (fails > 1 || !page) problem = 'offline'; // one lost request on a phone is nothing
    }
  }
  if (before !== seen()) whenIdle(render);
  schedule();
}

const over = () => (page?.event ? page.drafts.length > 0 && !(page.votes ?? []).some((v) => v.state !== 'published') && page.drafts.every((d) => d.phase === 'done') : page?.phase === 'done');
function schedule() {
  clearTimeout(timer);
  if (problem === 'gone' || document.visibilityState !== 'visible') return;
  const wait = fails ? Math.min(15000, 1500 * 2 ** (fails - 1)) : over() ? SLOW_POLL_MS : POLL_MS;
  timer = setTimeout(poll, wait * (0.85 + Math.random() * 0.3)); // so a room of phones doesn't ask in step
}

/** The phone woke up, or has a connection again. A request from before may never be answered. */
function wake() {
  if (document.visibilityState !== 'visible') return;
  if (Date.now() - lastHeard > TIMEOUT_MS) interrupt();
  if (fails) fails = 1;
  setTimeout(poll, 0);
  if (link) account(); // the organizer may have undone it
}
for (const [target, event] of [[document, 'visibilitychange'], [window, 'pageshow'], [window, 'online'], [window, 'focus']]) target.addEventListener(event, wake);

// ---- Cube votes ------------------------------------------------------------------------------

const VOTE_WAIT_MS = 1000; // after the last tap: ranking five cubes is one request, not five
let voteTimer = null;
let sendingVote = null; // the one that is on its way
const NONE_RANKED = { ranks: [], avoids: [] };
const NONE = { playing: null, ...NONE_RANKED };
/** What this phone's player wants in a vote: as it is here, or as the server has it. `playing: null`: they haven't said. */
const choiceIn = (vote) => me.votes[vote.id] ?? page.mine?.[vote.id] ?? NONE;

/** Choose: { playing, ranks, avoids }. Kept on this phone until the server has it. */
function choose(id, choice) {
  keep({ votes: { ...me.votes, [id]: { op: randomId(9), playing: choice.playing, ranks: choice.ranks, avoids: choice.avoids } } });
  clearTimeout(voteTimer);
  voteTimer = setTimeout(() => { voteTimer = null; act(sendVotes); }, VOTE_WAIT_MS);
}
async function sendVotes() {
  for (const [id, vote] of Object.entries(me.votes ?? {})) {
    if (!me.claimed) return;
    sendingVote = id;
    render();
    try {
      hear(await ask(`/votes/${id}${known()}`, 'PUT', vote));
      say('');
    } catch (error) {
      if (error.gone || !error.status || error.status >= 429) throw error;
      say(error.message);
    } finally {
      sendingVote = null;
    }
    // Unless it was changed again meanwhile
    if (me.votes[id]?.op === vote.op) {
      const { [id]: sent, ...votes } = me.votes;
      keep({ votes });
    }
  }
}
/** The phone goes back in a pocket right after the last tap: send it on the way out, and check when it's back. */
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' || !me.claimed) return;
  for (const [id, vote] of Object.entries(me.votes ?? {})) {
    fetch(`/api/live/${token}/votes/${id}`, { method: 'PUT', keepalive: true, headers: { 'X-Phone-Secret': me.secret, 'Content-Type': 'application/json' }, body: JSON.stringify(vote) }).catch(() => {});
  }
});

const titleOfVote = (v) => esc(v.name || 'the next draft');
/** Is this draft a pod of a cube vote that hasn't started? */
const isNewPod = (d) => d.phase === 'setup' && (page.votes ?? []).some((v) => v.pods?.includes(d.id));

function votesHtml() {
  return (page.votes ?? []).map((v) => {
    if (v.state === 'open') return voteHtml(v);
    const mine = choiceIn(v);
    if (v.state === 'closed') {
      const names = (list) => list.map((id) => v.cubes.find((c) => c.id === id)?.name).filter(Boolean).map(esc);
      const [ranks, avoids] = [names(mine.ranks), names(mine.avoids)];
      return `<section class="lv-me"><h2>Voting for ${titleOfVote(v)} has closed</h2>
        ${mine.playing ? `<p>The organizer is making the pods. Yours shows up here.</p>${ranks.length || avoids.length ? `<p class="muted">You ranked ${ranks.length ? ranks.map((n, i) => `${i + 1}. ${n}`).join(', ') : 'nothing'}${avoids.length ? `, and avoid ${listNames(avoids)}` : ''}.</p>` : ''}` : "<p>You aren't signed up. Do you want to play? Tell the organizer.</p>"}</section>`;
    }
    return v.waiting && mine.playing && !myDrafts().some((d) => v.pods.includes(d.id)) ? `<section class="lv-me"><h2>You have no pod yet</h2><p>The pods for ${titleOfVote(v)} are out, and you aren't in one. Tell the organizer.</p></section>` : '';
  }).join('');
}

function voteHtml(v) {
  const mine = choiceIn(v);
  const waiting = !!me.votes[v.id];
  const act = (what) => `data-act="${what}" data-vote="${v.id}"`;
  const title = `<h2>Which cubes do you want to play?</h2>${v.name || v.startsAt ? `<p class="muted">${[v.name && esc(v.name), v.startsAt && startText(v.startsAt)].filter(Boolean).join(', ')}</p>` : ''}`;
  if (!me.claimed) {
    return `<section class="lv-me">${title}${me.taken === me.player ? `<p>Another phone already picked ${esc(personName(me.player))}, so this one can't vote. If that's you, ask the organizer to free the name.</p>
      <button type="button" class="btn btn-secondary" data-act="claim">Try again</button>` : '<p class="muted">One moment…</p>'}</section>`;
  }
  const status = waiting ? (fails ? '<span class="tn-warn">Not sent yet. It goes out as soon as there\'s a connection</span>' : sendingVote || voteTimer ? 'Saving…' : 'Not sent yet') : mine.playing == null ? '' : 'Saved';
  if (mine.playing === false) {
    return `<section class="lv-me">${title}<p><strong>You're not playing this one.</strong></p><button type="button" class="btn btn-secondary" ${act('vote-in')}>I want to play</button><p class="lv-saved" role="status">${status}</p></section>`;
  }
  const { length } = mine.ranks;
  const some = length + mine.avoids.length > 0;
  return `<section class="lv-me lv-vote">${title}
    <p>Tap them in order: your favorite first. Avoid the ones you really don't want.</p>
    ${rankingHtml(v.cubes, mine, (what, cube) => `${act(what)} data-cube="${cube}"`)}
    <div class="lv-saved" role="status"><strong>${some ? (length ? `You ranked ${length} of ${v.cubes.length}` : 'You ranked nothing yet') : mine.playing ? "You're in, and any cube is fine" : "You haven't voted yet"}</strong> <span>${status}</span></div>
    <div class="lv-agree">${some ? `<button type="button" class="btn btn-ghost" ${act('vote-any')}>Start over</button>` : `<button type="button" class="btn ${mine.playing ? 'btn-ghost' : 'btn-secondary'}" ${act('vote-any')} ${mine.playing ? 'disabled' : ''}>Any cube is fine</button>`}
      <button type="button" class="btn btn-ghost" ${act('vote-out')}>I'm not playing</button></div>
    <p class="muted">You can change this until the organizer closes the vote. Only they can see it.</p></section>`;
}

/** Your pod, before round 1: where to sit, and between whom. */
function podHtml(d) {
  use(d);
  const seats = d.players;
  const at = seats.findIndex((p) => p.id === self);
  const beside = [seats[(at + seats.length - 1) % seats.length], seats[(at + 1) % seats.length]].map((p) => esc(p.name));
  return `<section class="lv-me"><p class="lv-table">${titleOf(d)}, seat <strong>${at + 1}</strong></p><h2>${d.cube ? `You're drafting ${esc(d.cube)}` : 'Your pod is ready'}</h2>
    <p>${seats.length > 2 ? `You sit between ${beside[0]} and ${beside[1]}, ${seats.length} players in all.` : `With ${beside[1]}.`}</p>
    <button type="button" class="btn btn-secondary" data-act="seats" data-id="${d.id}">See the whole table</button>
    <p class="muted">Your first opponent shows up here when round 1 starts.</p></section>`;
}

// ---- Someone who has an account here --------------------------------------------------------

/**
 * Ask about, make or undo the link between this name and the account signed in in this browser. Only
 * then is the code for signed-in requests fetched. Nobody else's page can tell that there is a link.
 */
async function account(method = 'GET', body = undefined) {
  let signedIn = false;
  try {
    signedIn = !!localStorage.getItem('token');
  } catch {
    // Storage is off
  }
  if (!signedIn) return;
  linkError = '';
  const before = JSON.stringify(link);
  try {
    const { default: api } = await import('./services/api.js');
    link = await api.request(`/tournaments/link/${token}`, { method, body: body && JSON.stringify(body), headers: { 'X-Phone-Secret': me.secret } });
  } catch (error) {
    if (error.status === 401) link = null;
    else if (method !== 'GET') linkError = error.status ? error.message : 'No connection. Try again in a moment';
  }
  if (linkError || before !== JSON.stringify(link)) whenIdle(render);
}

function linkHtml() {
  if (!link) return '';
  const name = esc(personName(me.player));
  const note = linkError ? `<p class="tn-notice" role="status">${esc(linkError)}</p>` : '';
  if (link.player === me.player) {
    return `<section class="lv-link">${note}<p>Your matches as ${name} are in ${esc(link.account)}'s match history.</p>
      <div class="lv-agree"><a class="btn btn-secondary" href="/tournament/matches">See my matches</a><button type="button" class="btn btn-ghost" data-act="unlink">Undo</button></div></section>`;
  }
  const other = link.player != null && personName(link.player);
  return `<section class="lv-link">${note}<p>${other ? `Your account is linked to ${esc(other)}.` : 'Keep your matches after today?'} The organizer will see that ${name} is ${esc(link.account)}. Other players won't.</p>
    <button type="button" class="btn btn-secondary" data-act="link">${other ? `Link to ${name} instead` : 'Add to my matches'}</button></section>`;
}

// ---- Drawing --------------------------------------------------------------------------------

function render() {
  if (problem === 'gone') {
    root.innerHTML = '<div class="lv-empty"><h1>This link is off</h1><p>The organizer turned it off or replaced it. Ask them for the new code.</p></div>';
    document.title = 'Tournament';
    return;
  }
  if (!page) {
    root.innerHTML = problem === 'offline' ? '<div class="lv-empty"><h1>No connection</h1><p>Trying again…</p></div>' : '<div class="lv-empty"><p>Loading…</p></div>';
    return;
  }
  document.title = page.name || 'Tournament';
  if (page.event) { renderEvent(); return; }
  use(page);
  draw(live.name || 'Tournament', stateOf(), clockHtml(), tabsOf(live), tab, tab === 'me' ? meHtml() : panelHtml(tab));
}

/** The page's frame, the same for a tournament and for an event. */
function draw(title, state, clock, tabs, on, panel) {
  // The list of names fills in while someone types theirs
  const typed = root.querySelector('#lv-name');
  const typing = typed && document.activeElement === typed && [typed.selectionStart, typed.selectionEnd];
  redraw(root, `<header class="lv-head">
      <div><h1>${esc(title)}</h1><p>${state}</p></div>${clock}
    </header>
    ${problem === 'offline' ? `<p class="lv-offline" role="status">No connection. This is from ${new Date(lastHeard).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.</p>` : ''}
    <div class="tn-tabs" role="tablist">${tabs.map(([id, label]) => `<button type="button" role="tab" data-act="tab" data-tab="${id}" aria-selected="${on === id}" class="${on === id ? 'active' : ''}">${label}</button>`).join('')}</div>
    <div role="tabpanel">${panel}</div>`);
  const field = typed && root.querySelector('#lv-name');
  if (field) {
    field.value = typed.value;
    if (typing) { field.focus({ preventScroll: true }); field.setSelectionRange(...typing); }
  }
  tick();
}
const stateOf = () => (live.phase === 'setup' ? 'Not started yet' : live.phase === 'done' ? 'Finished' : isTeam(live) ? teamState() : live.playoff ? roundName(live, live.round) : `Round ${live.round} of ${live.rounds}`);
const clockHtml = () => (hasClock(live) ? `<div class="lv-clock"><span class="tn-time" role="timer"></span><small>${live.timer.endsAt != null ? 'left in the round' : 'clock stopped'}</small></div>` : '');

/** One of the tournament's own tabs. */
function panelHtml(which) {
  if (which === 'round') return isTeam(live) ? podsHtml() : roundHtml();
  if (which === 'seating') return live.players.length ? seatingHtml(live, { me: self }) : later('No players yet.');
  if (live.phase === 'setup') return later('Standings start with round 1.');
  return live.format === 'single' ? placesHtml(live, { me: self }) : isTeam(live) ? teamStandingsHtml(live, { me: self }) : standingsHtml(live, { me: self });
}

// ---- An event's page ----

const EVENT_TABS = [['me', 'You'], ['drafts', 'Drafts'], ['overall', 'Standings']];
function renderEvent() {
  const { now: on, next } = scheduleOf(page.drafts.map((d) => ({ ...d, data: d })));
  const vote = (page.votes ?? []).find((v) => v.state === 'open');
  const pod = me.player != null && myDrafts().find(isNewPod);
  const state = pod ? `Next for you: ${titleOf(pod)}` : vote ? `Cube vote: ${titleOfVote(vote)}` : on.length ? `On now: ${on.map(titleOf).join(', ')}` : next.length ? `Next: ${titleOf(next[0])}${next[0].startsAt ? ` (${startText(next[0].startsAt)})` : ''}` : over() ? 'Finished' : 'Nothing on right now';
  const draft = tab === 'drafts' && page.drafts.find((d) => d.id === opened);
  const panel = tab === 'me' ? myEventHtml() : tab === 'overall' ? overallHtml(standings(), { me: me.player, left: page.drafts.filter((d) => !d.counts).map((d) => d.name || 'Draft') }) : draft ? draftHtml(draft) : scheduleHtml();
  draw(page.name, state, '', EVENT_TABS, tab, panel);
}
const standings = () => overallStandings(page.drafts.map((d) => ({ data: d, who: d.who, counts: d.counts })), page.people);
function startText(ms) {
  const at = new Date(ms);
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000);
  return days === 0 ? time : `${days > 0 && days < 7 ? at.toLocaleDateString([], { weekday: 'long' }) : at.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}
/** Its name, where it is and its clock. The clock is told apart by the draft's id. */
const draftHead = () => `<div class="le-head"><div><h3>${titleOf(live)}</h3><p>${[live.cube && esc(live.cube), stateOf()].filter(Boolean).join(' · ')}</p></div>
  ${hasClock(live) ? `<span class="tn-time" data-clock="${live.id}" role="timer"></span>` : ''}</div>`;

/** What to do now, in whichever draft; then what comes next, and how it went. */
function myEventHtml() {
  if (me.player == null) return pickerHtml();
  const mine = myDrafts();
  const inIt = (d) => stillPlaying(d).some((id) => d.who[id] === me.player);
  const on = mine.filter((d) => d.phase === 'playing').sort((a, b) => inIt(b) - inIt(a));
  const cards = on.map((d) => {
    use(d);
    return `<section class="le-draft">${draftHead()}${isTeam(live) ? teamMineHtml() : `<div class="lv-me">${mineHtml()}</div>${historyHtml()}`}</section>`;
  }).join('');
  const { next, later: rest, done } = scheduleOf(mine.map((d) => ({ ...d, data: d })));
  const pods = [...next, ...rest].filter(isNewPod);
  const asks = votesHtml() + pods.map(podHtml).join('');
  const coming = [...next, ...rest].filter((d) => !pods.includes(d));
  const row = (d, text) => `<li><button type="button" data-act="open" data-id="${d.id}"><strong>${titleOf(d)}</strong><span>${text}</span></button></li>`;
  const soon = coming.map((d) => row(d, [d.startsAt ? startText(d.startsAt) : 'Not started yet', d.cube && esc(d.cube), `you're in seat ${d.players.findIndex((p) => d.who[p.id] === me.player) + 1}`].filter(Boolean).join(' · '))).join('');
  const over_ = done.map((d) => {
    use(d);
    const place = isTeam(d) || d.playoff ? null : table(d).find((r) => r.id === self);
    const at = d.playoff && placesOf(d).find((p) => p.id === self);
    return row(d, place ? `${ordinal(place.rank)} of ${d.players.length}, ${place.wins}-${place.losses}-${place.draws}` : at ? `${placeText(at)} of ${d.players.length}` : 'Finished');
  }).join('');
  const total = standings().find((r) => r.id === me.player && r.wins + r.losses + r.draws);
  const idle = on.length || asks ? '' : `<section class="lv-me"><h2>${coming.length ? "You're not playing right now" : done.length ? "You've played all your drafts" : "You're not in a draft yet"}</h2>
    <p>${coming.length ? 'Your table shows up here when your next draft starts.' : done.length ? 'If you join another one, it shows up here by itself.' : 'The organizer puts you in one. It shows up here by itself.'}</p></section>`;
  return `<div class="le-now">${said_()}${asks}${cards}${idle}
    ${soon ? `<section><h3 class="le-title">Coming up for you</h3><ul class="le-list">${soon}</ul></section>` : ''}
    ${total || over_ ? `<section><h3 class="le-title">${total ? `Overall: ${ordinal(total.rank)}, ${total.points} points, ${total.wins}-${total.losses}-${total.draws}` : 'Finished'}</h3>${over_ ? `<ul class="le-list">${over_}</ul>` : ''}</section>` : ''}</div>${linkHtml()}${notMe()}`;
}
/** A message that isn't about one of the drafts. */
const said_ = () => (message && messageAt == null ? `<p class="tn-notice" role="status">${esc(message)}</p>` : '');

function scheduleHtml() {
  const s = scheduleOf(page.drafts.map((d) => ({ ...d, data: d })));
  const part = (title, list) => (list.length ? `<h3 class="le-title">${title}</h3><ul class="le-list">${list.map((d) => {
    use(d);
    const mine = Object.values(d.who).includes(me.player);
    return `<li><button type="button" data-act="open" data-id="${d.id}"><strong>${titleOf(d)}</strong><span>${[d.cube && esc(d.cube), d.phase === 'setup' ? (d.startsAt ? startText(d.startsAt) : 'not started yet') : stateOf(), `${d.players.length} players`, mine && `<b class="mine">${d.phase === 'done' ? 'you played' : 'you play'}</b>`].filter(Boolean).join(' · ')}</span></button></li>`;
  }).join('')}</ul>` : '');
  return page.drafts.length ? part('On now', s.now) + part(s.next.some((d) => d.startsAt) ? 'Next' : 'Not started', s.next) + part('Later', s.later) + part('Finished', s.done) : later('The drafts show up here when the organizer adds them.');
}

let draftTab = 'round';
function draftHtml(d) {
  use(d);
  const tabs = tabsOf(live).slice(1);
  return `<button type="button" class="btn btn-secondary btn-sm le-back" data-act="open" data-id="">All drafts</button>${draftHead()}
    <div class="lv-rounds" role="group" aria-label="Show">${tabs.map(([id, label]) => `<button type="button" class="btn btn-sm ${draftTab === id ? 'btn-primary' : 'btn-secondary'}" data-act="draft-tab" data-tab="${id}" aria-pressed="${draftTab === id}">${label}</button>`).join('')}</div>
    ${panelHtml(draftTab)}`;
}

const later = (text) => `<p class="lv-later">${text}</p>`;

function tick() {
  if (!page) return;
  for (const el of root.querySelectorAll('.tn-time')) {
    const t = page.event ? page.drafts.find((d) => d.id === Number(el.dataset.clock)) : page;
    if (t) showClock(el, t, now());
  }
}

const notMe = () => `<p class="lv-notme">You're following ${esc(personName(me.player))}. <button type="button" class="btn btn-ghost btn-sm" data-act="unpick">Not you?</button></p>`;
function meHtml() {
  return me.player == null ? pickerHtml() : `${isTeam(live) ? teamMineHtml() : `<section class="lv-me">${mineHtml()}</section>${historyHtml()}`}${linkHtml()}
    ${notMe()}`;
}

function pickerHtml() {
  const joins = (page.votes ?? []).some((v) => v.state === 'open' && v.self);
  if (!everyone().length && !joins) return later('The organizer is still adding players. This page fills in by itself.');
  const names = [...everyone()].sort((a, b) => a.name.localeCompare(b.name)).map((p) => {
    const taken = page.picked.includes(p.id);
    return `<button type="button" class="btn btn-secondary" data-act="pick" data-id="${p.id}"><span>${esc(p.name)}</span>${taken ? '<small>picked</small>' : ''}</button>`;
  }).join('');
  return `<section class="lv-pick"><h2>Which one is you?</h2>
    ${message ? `<p class="tn-notice" role="status">${esc(message)}</p>` : `<p class="muted">Pick your name to ${(page.votes ?? []).some((v) => v.state === 'open') ? 'choose your cubes, and to ' : ''}see your table${page.event ? ' in every draft' : ' each round'}. This phone remembers it.</p>`}
    <div class="lv-names">${names}</div>
    ${joins ? `<form class="lv-join" data-form="join"><label for="lv-name">${names ? 'Not in this list?' : 'Your name'}</label><div class="tn-add"><input type="text" class="tn-input" id="lv-name" name="name" maxlength="40" placeholder="Your name" autocomplete="off" autocapitalize="words" enterkeyhint="done"><button type="submit" class="btn btn-secondary">Add me</button></div></form>` : ''}</section>`;
}

function mineHtml() {
  const seat = live.players.findIndex((p) => p.id === self);
  const row = live.phase === 'setup' ? null : table(live).find((r) => r.id === self);
  if (live.phase === 'setup') return `<h2>You're in seat ${seat + 1}</h2><p>${live.format === 'single' ? "The bracket hasn't" : "Round 1 hasn't"} started. Your table shows up here when it does.</p>`;
  if (live.playoff) return bracketMineHtml(seat);
  if (live.phase === 'done') {
    return `<h2>You finished ${ordinal(row.rank)} of ${live.players.length}</h2><p>${row.points} points, ${row.wins}-${row.losses}-${row.draws}. ${row.rank === 1 ? 'Congratulations!' : `${esc(table(live)[0].player)} won.`}</p>`;
  }
  const m = myMatch();
  if (!m && live.players[seat].late?.from > live.round) return `<h2>You join in round ${live.players[seat].late.from}</h2><p>Your table shows up here when it starts.</p>`;
  if (!m) return live.players[seat].dropped ? "<h2>You've dropped out</h2><p>You won't be paired again. If that's wrong, tell the organizer.</p>" : "<h2>You're not paired this round</h2><p>If that's wrong, tell the organizer.</p>";
  if (m.seat_b == null) return '<h2>You have a bye this round</h2><p>It counts as a 2-0 win. The next round shows up here.</p>';
  const opponent = mySide(m) === 'a' ? m.seat_b : m.seat_a;
  return `<p class="lv-table">Table <strong>${m.table}</strong></p><h2>You're playing ${esc(nameOf(opponent))}</h2>${resultHtml(m, nameOf(opponent))}`;
}

/** Where this player stands in the bracket: playing, waiting for an opponent, out, or the winner. */
function bracketMineHtml(seat) {
  const place = placesOf(live).find((p) => p.id === self);
  const champion = winnerOf(live);
  const won = champion != null ? ` ${esc(nameOf(champion))} won.` : '';
  const m = myMatch();
  if (!m) {
    return live.phase === 'done' || live.players[seat].dropped ? `<h2>You finished ${placeText(place)}</h2><p>Of ${live.players.length} players.${won}</p>`
      : `<h2>You finished ${placeText(place)}</h2><p>The top ${live.playoff.seeds.length} play on. Follow them in the bracket.${won}</p>`;
  }
  const rounds = bracketOf(live);
  const at = m.round - live.playoff.from;
  const spot = rounds[at].findIndex((s) => s.match && s.a === m.seat_a);
  const slot = rounds[at][spot];
  const rival = mySide(m) === 'a' ? m.seat_b : m.seat_a;
  const result = m.seat_b == null || slot.walkover ? '' : resultHtml(m, nameOf(rival));
  if (slot.winner == null) return `<p class="lv-table">${matchName(live, m.round)}, table <strong>${m.table}</strong></p><h2>You're playing ${esc(nameOf(rival))}</h2>${result}`;
  if (slot.winner !== self) {
    const why = live.players[seat].dropped ? "You've dropped out." : `${esc(nameOf(rival))} goes through.`;
    return `<h2>You finished ${placeText(place)}</h2><p>${champion != null ? won : why}</p>${result}`;
  }
  if (at === rounds.length - 1) return `<h2>You won the tournament</h2><p>Congratulations!</p>${result}`;
  // Through, and the next opponent isn't known yet
  const next = rounds[at + 1][Math.floor(spot / 2)];
  const other = rounds[at][spot ^ 1];
  const names = [other.a, other.b].filter((id) => id != null).map((id) => esc(nameOf(id)));
  return `<h2>${m.seat_b == null ? 'You start in' : "You're through to"} the ${roundName(live, next.round).toLowerCase()}</h2>
    <p>${slot.walkover ? `${esc(nameOf(rival))} dropped out. ` : ''}You play the winner at table ${other.table}${names.length === 2 ? `: ${names.join(' or ')}` : ''}.</p>${result}`;
}

const ordinal = (n) => placeText({ from: n, to: n });
/** A score with this player's wins first, in words. */
const words = (s) => `${s[0] > s[1] ? 'you won' : s[0] < s[1] ? 'you lost' : 'a draw,'} ${s[0]}-${s[1]}`;

function resultHtml(m, rival) {
  const opp = esc(rival);
  // In a team draft there can be two of these at once, so it's said above them
  const note = said() && !isTeam(live) && (!page.event || messageAt != null) ? `<p class="tn-notice" role="status">${esc(said())}</p>` : '';
  const score = turn(m, scoreOf(m));
  const side = mySide(m);
  const act = (what) => `data-act="${what}" data-match="${keyOf(m)}"`;
  if (me.pending && [me.pending.round, me.pending.opponent, me.pending.draft].filter(Boolean).join(':') === keyOf(m)) return `<div class="lv-result"><p><strong>Sending: ${words(me.pending.score)}…</strong></p><p class="muted">Keep this page open. It goes through as soon as there's a connection.</p></div>`;
  // Two of the people running it entered different scores, or players did before reporting was turned off
  if (m.other && (m.by === 'staff' || !live.reporting)) return `<div class="lv-result disputed">${note}<p><strong>Two different scores were entered</strong></p><p class="muted">The organizer will settle it.</p></div>`;
  if (!live.reporting || live.phase === 'done') return score ? `<div class="lv-result"><p><strong>Result: ${words(score)}</strong></p></div>` : '<p class="muted">Tell the organizer your result when you finish.</p>';
  if (!me.claimed) {
    return `<div class="lv-result">${score ? `<p><strong>Result: ${words(score)}</strong></p>` : ''}<p class="muted">Another phone already picked ${esc(nameOf(self))}, so this one can't report results. If that's you, ask the organizer to free the name.</p>
      <button type="button" class="btn btn-secondary" data-act="claim">Try again</button></div>`;
  }
  if (m.by === 'staff') return `<div class="lv-result">${note}<p><strong>Result: ${words(score)}</strong></p><p class="muted">Entered by the organizer. Tell them if it's wrong.</p></div>`;
  if (m.by === 'both') return `<div class="lv-result">${note}<p><strong>Result: ${words(score)}</strong></p><p class="muted">You both agree.</p></div>`;
  const mine = m.by === side ? score : m.other?.by === side ? turn(m, m.other.score) : null;
  if (changing === keyOf(m) || !score) return note + scoresHtml(m, mine, !!score);
  if (m.other) {
    const theirs = m.by === side ? turn(m, m.other.score) : score;
    return `<div class="lv-result disputed">${note}<p><strong>Your scores don't match</strong></p><p>You said ${words(mine)}. ${opp} said ${words(theirs)}.</p><p class="muted">The organizer will settle it.</p>
      <button type="button" class="btn btn-secondary" ${act('change')}>Change mine</button></div>`;
  }
  if (mine) {
    return `<div class="lv-result">${note}<p><strong>You reported: ${words(mine)}</strong></p><p class="muted">It counts, unless ${opp} says otherwise.</p>
      <button type="button" class="btn btn-secondary" ${act('change')}>Change it</button></div>`;
  }
  return `<div class="lv-result">${note}<p><strong>${opp} reported: ${words(score)}</strong></p>
    <div class="lv-agree"><button type="button" class="btn btn-primary" ${act('score')} data-score="${score.join(',')}">That's right</button>
    <button type="button" class="btn btn-secondary" ${act('change')}>That's wrong</button></div></div>`;
}

function scoresHtml(m, mine, again) {
  const button = (s, label) => `<button type="button" class="btn btn-secondary ${sameScore(mine, s) ? 'active' : ''}" data-act="score" data-match="${keyOf(m)}" data-score="${s.join(',')}">${label}</button>`;
  const list = (scores) => scores.filter((s) => !live.playoff || s[0] !== s[1]).map((s) => button(s, label(s))).join('');
  const label = (s) => (s[0] > s[1] ? `I won ${s[0]}-${s[1]}` : s[0] < s[1] ? `I lost ${s[0]}-${s[1]}` : `Draw ${s[0]}-${s[1]}`);
  return `<div class="lv-report"><h3>${again ? 'What was the score?' : 'When you finish, tap the score'}</h3>
    <div class="lv-scores ${live.playoff ? 'even' : ''}">${list(RESULTS)}</div>
    <h3>${(live.playoff || isTeam(live)) && untimedOf(live) ? 'Cut short?' : 'Ran out of time?'}</h3><div class="lv-scores short ${live.playoff ? 'even' : ''}">${list(SHORT_RESULTS)}</div>
    ${again ? '<button type="button" class="btn btn-ghost" data-act="keep">Cancel</button>' : ''}</div>`;
}

// ---- Team drafts ----

/** Where this player's pod is; without a name, or a team, where the last one is. */
function teamState() {
  const at = self == null ? null : seatOf(live, self);
  if (at || pods(live) === 1) {
    const pod = at ? at.team >> 1 : 0;
    return `${pods(live) > 1 ? `Pod ${pod + 1}, ` : ''}${podScore(live, pod).left ? `round ${podRound(live, pod)} of ${live.rounds}` : 'all played'}`.replace(/^[ra]/, (c) => c.toUpperCase());
  }
  return `${pods(live)} pods`;
}

/** The team, its score, who to play now, and the last result while it can still be changed here. */
function teamMineHtml() {
  const at = seatOf(live, self);
  const card = (html) => `<section class="lv-me">${html}</section>`;
  const setup = live.phase === 'setup';
  if (!at) return card(setup ? "<h2>You're not in a team yet</h2><p>The organizer is still making them. Yours shows up here.</p>" : "<h2>You're not in a team</h2><p>If that's wrong, tell the organizer.</p>");
  const name = esc(teamName(live, at.team));
  const mates = members(live, at.team).filter((p, seat) => seat !== at.seat).map((p) => esc(p.name));
  const team = `<p class="lv-team"><strong>${name}</strong>${mates.length ? ` with ${listNames(mates)}` : ''}</p>`;
  const pod = at.team >> 1;
  if (setup) return card(`${team}<h2>You're in seat ${at.no}${live.teams.length > 2 ? ` of pod ${pod + 1}` : ''}</h2><p>Round 1 hasn't started. Your table shows up here when it does.</p>`);
  const mine = live.matches.filter(plays);
  const next = myMatch();
  const last = mine.filter((m) => m.reported).at(-1);
  // Agreed on, or entered by the organizer: nothing to do about it here
  const open = last && live.phase === 'playing' && live.reporting && me.claimed && (last.other || ['a', 'b'].includes(last.by)) && canStillReport(live, last.round, self) ? last : null;
  const myself = live.players.find((p) => p.id === self);
  let now;
  if (!at.holds) now = `<h2>${esc(nameOf(holderOf(live.teams[at.team].seats[at.seat])))} took your place</h2><p>The matches you played still count, for you and for ${name}.</p>`;
  else if (myself.dropped) now = `<h2>You've left</h2><p>Matches you hadn't played are wins for your opponents. If that's wrong, tell the organizer.</p>`;
  else if (next) {
    const rival = rivalOf(next);
    const busy = !isReady(live, next) && live.matches.find((m) => m.round < next.round && [m.seat_a, m.seat_b].includes(rival) && toPlay(live, m));
    now = `<p class="lv-table">Round ${next.round}, table <strong>${next.table}</strong></p><h2>You're playing ${esc(nameOf(rival))}</h2>
      ${busy ? `<p>${esc(nameOf(rival))} is still playing round ${busy.round}.</p>` : ''}${resultHtml(next, nameOf(rival))}
      ${podScore(live, pod).winner != null && live.reporting ? '<p class="muted">The pod is decided, but every match counts in the standings. Rather stop? Tap "I lost 0-2" to concede.</p>' : ''}`;
  } else {
    const s = podScore(live, pod);
    const left = s.left ? ` Your team still plays ${s.left} more.` : '';
    now = `<h2>${s.winner == null ? s.drawn ? 'Your pod ended in a draw' : "You've played all your matches" : s.winner === at.team ? `${name} won${pods(live) > 1 ? ' the pod' : ''}` : `${esc(teamName(live, s.winner))} won${pods(live) > 1 ? ' the pod' : ''}`}</h2>
      <p>${s.winner === at.team ? 'Congratulations! ' : ''}${s.winner == null && !s.drawn ? left.trim() : `${s.wins[at.team % 2]} matches to ${s.wins[1 - (at.team % 2)]}.${left}`}</p>`;
  }
  const note = said() && (!page.event || messageAt != null) ? `<p class="tn-notice" role="status">${esc(said())}</p>` : '';
  const rest = mine.filter((m) => m !== next && m !== open);
  const rows = rest.map((m) => {
    const won = walkover(live, m);
    const score = turn(m, scoreOf(m));
    const how = m.other ? 'being settled' : score ? `${score[0] > score[1] ? 'won' : score[0] < score[1] ? 'lost' : 'drew'} ${score[0]}-${score[1]}` : won === 'none' ? 'not played' : won ? (myself.dropped ? 'you left' : 'they left, 2-0') : 'to come';
    return `<li><span>Round ${m.round}</span><strong>${esc(nameOf(rivalOf(m)))}</strong><span>${how}</span></li>`;
  }).join('');
  return `${scoreHtml(live, pod, { me: at.team })}${note}${card(team + now)}
    ${open ? `<section class="lv-me lv-last"><h3>Round ${open.round} against ${esc(nameOf(rivalOf(open)))}</h3>${resultHtml(open, nameOf(rivalOf(open)))}</section>` : ''}
    ${rows ? `<section class="lv-history"><h3>Your ${next || open ? 'other ' : ''}matches</h3><ul>${rows}</ul></section>` : ''}`;
}

/** Every pod's score and matches, this player's own first. */
function podsHtml() {
  if (!live.matches.length) return later('The matches show up here when play starts.');
  const at = self == null ? null : seatOf(live, self);
  const mine = at ? at.team >> 1 : 0;
  const order = Array.from({ length: pods(live) }, (_, i) => i).sort((x, y) => (y === mine) - (x === mine) || x - y);
  const side = (m, id, won) => `<strong class="${won ? 'won' : ''} ${id === self ? 'me' : ''}">${esc(nameOf(id))}${!m.reported && live.players.find((p) => p.id === id).dropped ? '<small>left</small>' : ''}</strong>`;
  const row = (m) => {
    const s = countedScore(live, m);
    const score = m.other ? '<span class="lv-score" title="Two different scores were entered">being settled</span>' : `<span class="lv-score">${s ? (walkover(live, m) === 'none' ? 'not played' : `${s[0]}-${s[1]}`) : 'vs'}</span>`;
    return `<li class="${plays(m) ? 'mine' : ''}"><span class="lv-no" aria-label="Table ${m.table}">${m.table}</span>${side(m, m.seat_a, s && s[0] > s[1])}${score}${side(m, m.seat_b, s && s[1] > s[0])}</li>`;
  };
  return `${order.map((pod) => `<section class="lv-pod">${scoreHtml(live, pod, { me: at?.team ?? null })}
    ${[1, 2, 3].map((r) => `<h3>Round ${r}</h3><ul class="lv-pairs">${r === 1 ? '<li class="lv-pairs-head" aria-hidden="true"><span class="lv-no">Table</span></li>' : ''}${matchesOfPod(live, pod).filter((m) => m.round === r).map(row).join('')}</ul>`).join('')}</section>`).join('')}
    <p class="an-note">${RULES}</p>`;
}

function historyHtml() {
  const shown = live.playoff ? myMatch() : live.phase === 'done' ? null : { round: live.round };
  const rows = live.matches.filter((m) => plays(m) && m.round !== shown?.round).map((m) => {
    const score = turn(m, scoreOf(m));
    const text = m.seat_b == null ? 'Bye' : `${esc(nameOf(mySide(m) === 'a' ? m.seat_b : m.seat_a))}`;
    return `<li><span>${matchName(live, m.round)}</span><strong>${text}</strong><span>${m.seat_b == null && inBracket(live, m.round) ? 'went through' : m.other ? 'being settled' : !score ? 'no result' : `${score[0] > score[1] ? 'won' : score[0] < score[1] ? 'lost' : 'drew'} ${score[0]}-${score[1]}`}</span></li>`;
  });
  if (!rows.length) return '';
  const r = table(live).find((x) => x.id === self);
  return `<section class="lv-history"><h3>Your ${live.playoff ? 'other ' : ''}matches${live.phase === 'done' || live.format === 'single' ? '' : ` <span class="muted">${r.points} points, ${r.wins}-${r.losses}-${r.draws}, ${ordinal(r.rank)}</span>`}</h3><ul>${rows.join('')}</ul></section>`;
}

function roundHtml() {
  if (!live.round) return later(live.format === 'single' ? 'The bracket shows up here.' : 'Round 1 pairings show up here.');
  const swiss = live.playoff ? live.playoff.from - 1 : live.round;
  const round = shownRound ?? live.round;
  const side = (m, id, won) => `<strong class="${won ? 'won' : ''} ${id === self ? 'me' : ''}">${esc(nameOf(id))}</strong>`;
  const rows = live.matches.filter((m) => m.round === round).map((m) => {
    if (m.seat_b == null) return `<li class="bye"><span class="lv-no"></span>${side(m, m.seat_a)}<span class="lv-score">bye</span><span></span></li>`;
    const score = m.other ? '<span class="lv-score" title="Two different scores were reported">being settled</span>'
      : `<span class="lv-score">${m.reported ? `${m.wins_a}-${m.wins_b}` : 'vs'}</span>`;
    return `<li class="${[m.seat_a, m.seat_b].includes(self) ? 'mine' : ''}"><span class="lv-no" aria-label="Table ${m.table}">${m.table}</span>${side(m, m.seat_a, m.wins_a > m.wins_b)}${score}${side(m, m.seat_b, m.wins_b > m.wins_a)}</li>`;
  }).join('');
  const chip = (r, label, on) => `<button type="button" class="btn btn-sm ${on ? 'btn-primary' : 'btn-secondary'}" data-act="round" data-round="${r}" aria-pressed="${on}">${label}</button>`;
  const rounds = swiss > (live.playoff ? 0 : 1) ? `<div class="lv-rounds" role="group" aria-label="Round">${live.playoff ? chip(live.round, 'Playoff', inBracket(live, round)) : ''}${Array.from({ length: swiss }, (_, i) => i + 1).map((r) => chip(r, `Round ${r}`, r === round)).join('')}</div>` : '';
  if (inBracket(live, round)) {
    return `${rounds}${championHtml(live)}${bracketHtml(live, { me: self })}
      ${winnerOf(live) != null && live.format !== 'single' ? `<h3 class="tn-part">Final places</h3>${placesHtml(live, { me: self })}` : ''}`;
  }
  return `${rounds}<ul class="lv-pairs"><li class="lv-pairs-head" aria-hidden="true"><span class="lv-no">Table</span></li>${rows}</ul>`;
}

// ---- Input ----------------------------------------------------------------------------------

root.addEventListener('submit', (e) => {
  e.preventDefault();
  const input = e.target.elements.name;
  const name = input.value.trim();
  if (!name) { input.focus(); return; }
  act(async () => {
    try {
      hear(await ask(`/names${known()}`, 'POST', { name }));
      keep({ player: page.you, claimed: true, taken: null, votes: {} });
      say('');
      window.scrollTo(0, 0);
    } catch (error) {
      if (error.gone || !error.status || error.status >= 429) { say('No connection. Try again in a moment'); throw error; }
      say(error.message);
      window.scrollTo(0, 0);
    }
  });
});

root.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn || !page) return;
  switch (btn.dataset.act) {
    case 'tab': tab = btn.dataset.tab; shownRound = null; opened = null; break;
    case 'open':
      tab = 'drafts';
      opened = Number(btn.dataset.id) || null;
      draftTab = 'round';
      shownRound = null;
      window.scrollTo(0, 0);
      break;
    case 'seats': tab = 'drafts'; opened = Number(btn.dataset.id); draftTab = 'seating'; window.scrollTo(0, 0); break;
    case 'rank': case 'avoid': case 'vote-any': case 'vote-out': case 'vote-in': {
      const vote = page.votes.find((v) => v.id === Number(btn.dataset.vote));
      const what = btn.dataset.act;
      const cube = Number(btn.dataset.cube);
      say('');
      const mine = choiceIn(vote);
      choose(vote.id, { playing: what !== 'vote-out', ...(what === 'rank' ? tapRank(mine, cube) : what === 'avoid' ? tapAvoid(mine, cube) : what === 'vote-any' ? NONE_RANKED : { ranks: mine.ranks, avoids: mine.avoids }) });
      break;
    }
    case 'draft-tab': draftTab = btn.dataset.tab; shownRound = null; break;
    case 'round': shownRound = Number(btn.dataset.round); break;
    case 'pick':
      say('');
      keep({ player: Number(btn.dataset.id), claimed: false, taken: null, votes: {} });
      window.scrollTo(0, 0);
      if (takesNames()) act(claim);
      break;
    case 'claim': act(claim); return;
    case 'link': account('PUT', { player: me.player }); return;
    case 'unlink': account('DELETE'); return;
    case 'unpick': {
      const { claimed } = me;
      say('');
      changing = null;
      keep({ player: null, claimed: false, pending: null, taken: null, votes: {} });
      if (claimed) act(async () => hear(await ask(`/me${known()}`, 'DELETE')));
      break;
    }
    case 'change': changing = btn.dataset.match; say(''); break;
    case 'keep': changing = null; break;
    case 'score': {
      const [round, opponent, draft] = btn.dataset.match.split(':').map(Number);
      changing = null;
      say('');
      keep({ pending: { id: randomId(12), ...(draft && { draft }), round, opponent, score: btn.dataset.score.split(',').map(Number) } });
      act(sendResult);
      break;
    }
    default:
  }
  render();
});

/** Something the player asked for: now, and again with the next poll if the connection fails. */
async function act(todo) {
  try {
    await todo();
  } catch (error) {
    if (error.gone) { problem = 'gone'; page = null; } else fails = Math.max(1, fails);
  }
  whenIdle(render);
  schedule();
}

// A signed-in organizer keeps their theme; everyone else gets what their phone is set to
let theme = null;
try {
  theme = localStorage.getItem('theme');
} catch {
  // Storage is off
}
document.documentElement.dataset.theme = theme && /^[a-z-]+$/.test(theme) ? theme : window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'lotus';
document.querySelector('meta[name="theme-color"]').content = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();

render();
poll();
account();
setInterval(tick, 500);
