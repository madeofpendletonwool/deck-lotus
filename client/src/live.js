/**
 * A tournament's public page (/t/<token>), for players without an account: which table they're at,
 * the clock, pairings, standings and seats, and their own result when the organizer allows it. It is
 * a page of its own, without the app, so it loads fast on a venue's wifi.
 *
 * It asks the server every few seconds, and at once when the phone wakes up.
 */
import { esc } from './utils/escape.js';
import {
  bracketHtml, championHtml, idleDrawing, placeText, placesHtml, redraw, seatingHtml, showClock, standingsHtml,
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

let live = null; // what the server sent last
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

/** Kept on the phone: { secret, player, claimed: the server knows, pending: a result not sent yet } */
const KEY = `live:${token}`;
let me = { secret: randomId(16), player: null, claimed: false, pending: null };
try {
  me = { ...me, ...JSON.parse(localStorage.getItem(KEY)) };
} catch {
  // Nothing kept, or storage is off
}
function keep(changes) {
  me = { ...me, ...changes };
  try {
    localStorage.setItem(KEY, JSON.stringify(me));
  } catch {
    // Private browsing: it lasts until the page closes
  }
}

const now = () => Date.now() + skew;
const nameOf = (id) => live.players.find((p) => p.id === id)?.name ?? '';
const plays = (m) => [m.seat_a, m.seat_b].includes(me.player);
const rivalOf = (m) => (m.seat_a === me.player ? m.seat_b : m.seat_a);
const keyOf = (m) => `${m.round}:${rivalOf(m)}`;
/** This round's match. In the bracket, the furthest one this player got to. In a team draft, their next one. */
const myMatch = () => (isTeam(live) ? live.matches.find((m) => plays(m) && toPlay(live, m)) : live.playoff ? live.matches.filter((m) => inBracket(live, m.round) && plays(m)).at(-1)
  : live.matches.find((m) => m.round === live.round && plays(m)));
/** What this phone is waiting for: it changes when there's somebody new to play. */
const myTurn = () => {
  if (isTeam(live)) return `${live.phase}:${myMatch() ? keyOf(myMatch()) : ''}`;
  const m = live.playoff && myMatch();
  return m ? `${m.round}:${m.seat_a}:${m.seat_b}` : live.round;
};
const mySide = (m) => (m.seat_a === me.player ? 'a' : 'b');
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

/** Take in what the server sent, and draw it if anything changed. */
function hear(data) {
  if (data.same) return;
  const before = live && { turn: myTurn(), round: live.round };
  live = data;
  if (me.player != null && !live.players.some((p) => p.id === me.player)) keep({ player: null, claimed: false, pending: null });
  if (live.reporting && me.claimed && live.you !== me.player) {
    message = `The organizer freed the name ${nameOf(me.player)}. Pick yours.`;
    keep({ player: null, claimed: false, pending: null });
  }
  if (before && before.turn !== myTurn()) {
    shownRound = null;
    changing = null;
    message = '';
    if (live.round >= before.round) navigator.vibrate?.(200);
  }
}

/** Tell the server which name this phone goes by, once players may report. */
async function claim() {
  try {
    hear(await ask('/me', 'PUT', { player: me.player }));
    keep({ claimed: true, taken: null });
    message = '';
  } catch (error) {
    if (!error.status || error.status >= 429) throw error;
    keep({ claimed: false, taken: me.player });
  }
}

async function sendResult() {
  const { pending } = me;
  try {
    hear(await ask('/results', 'POST', pending));
    message = '';
  } catch (error) {
    if (error.gone || !error.status || error.status >= 429) throw error;
    message = error.message;
  }
  if (me.pending === pending) keep({ pending: null });
}

async function poll() {
  clearTimeout(timer);
  if (asking || problem === 'gone') return;
  const before = JSON.stringify([live?.v, problem, message, me]);
  try {
    hear(await ask(live ? `?v=${encodeURIComponent(live.v)}` : ''));
    if (live.reporting && me.player != null && !me.claimed && me.taken !== me.player) await claim();
    if (me.pending) await sendResult();
  } catch (error) {
    if (error.gone) {
      problem = 'gone';
      live = null;
    } else if (!error.cut) {
      fails++;
      if (fails > 1 || !live) problem = 'offline'; // one lost request on a phone is nothing
    }
  }
  if (before !== JSON.stringify([live?.v, problem, message, me])) whenIdle(render);
  schedule();
}

function schedule() {
  clearTimeout(timer);
  if (problem === 'gone' || document.visibilityState !== 'visible') return;
  const wait = fails ? Math.min(15000, 1500 * 2 ** (fails - 1)) : live?.phase === 'done' ? SLOW_POLL_MS : POLL_MS;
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
  const name = esc(nameOf(me.player));
  const note = linkError ? `<p class="tn-notice" role="status">${esc(linkError)}</p>` : '';
  if (link.player === me.player) {
    return `<section class="lv-link">${note}<p>Your matches as ${name} are in ${esc(link.account)}'s match history.</p>
      <div class="lv-agree"><a class="btn btn-secondary" href="/tournament/matches">See my matches</a><button type="button" class="btn btn-ghost" data-act="unlink">Undo</button></div></section>`;
  }
  const other = link.player != null && nameOf(link.player);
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
  if (!live) {
    root.innerHTML = problem === 'offline' ? '<div class="lv-empty"><h1>No connection</h1><p>Trying again…</p></div>' : '<div class="lv-empty"><p>Loading…</p></div>';
    return;
  }
  document.title = live.name || 'Tournament';
  const state = live.phase === 'setup' ? 'Not started yet' : live.phase === 'done' ? 'Finished' : isTeam(live) ? teamState() : live.playoff ? roundName(live, live.round) : `Round ${live.round} of ${live.rounds}`;
  const clock = hasClock(live);
  const standings = () => (live.phase === 'setup' ? later('Standings start with round 1.')
    : live.format === 'single' ? placesHtml(live, { me: me.player }) : isTeam(live) ? teamStandingsHtml(live, { me: me.player }) : standingsHtml(live, { me: me.player }));
  const panel = { me: meHtml, round: isTeam(live) ? podsHtml : roundHtml, standings, seating: () => (live.players.length ? seatingHtml(live, { me: me.player }) : later('No players yet.')) }[tab]();
  redraw(root, `<header class="lv-head">
      <div><h1>${esc(live.name || 'Tournament')}</h1><p>${state}</p></div>
      ${clock ? `<div class="lv-clock"><span class="tn-time" role="timer"></span><small>${live.timer.endsAt != null ? 'left in the round' : 'clock stopped'}</small></div>` : ''}
    </header>
    ${problem === 'offline' ? `<p class="lv-offline" role="status">No connection. This is from ${new Date(lastHeard).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.</p>` : ''}
    <div class="tn-tabs" role="tablist">${tabsOf(live).map(([id, label]) => `<button type="button" role="tab" data-act="tab" data-tab="${id}" aria-selected="${tab === id}" class="${tab === id ? 'active' : ''}">${label}</button>`).join('')}</div>
    <div role="tabpanel">${panel}</div>`);
  tick();
}
const later = (text) => `<p class="lv-later">${text}</p>`;

function tick() {
  const el = root.querySelector('.tn-time');
  if (el && live) showClock(el, live, now());
}

function meHtml() {
  return me.player == null ? pickerHtml() : `${isTeam(live) ? teamMineHtml() : `<section class="lv-me">${mineHtml()}</section>${historyHtml()}`}${linkHtml()}
    <p class="lv-notme">You're following ${esc(nameOf(me.player))}. <button type="button" class="btn btn-ghost btn-sm" data-act="unpick">Not you?</button></p>`;
}

function pickerHtml() {
  if (!live.players.length) return later('The organizer is still adding players. This page fills in by itself.');
  const names = [...live.players].sort((a, b) => a.name.localeCompare(b.name)).map((p) => {
    const taken = live.picked.includes(p.id);
    return `<button type="button" class="btn btn-secondary" data-act="pick" data-id="${p.id}"><span>${esc(p.name)}</span>${taken ? '<small>picked</small>' : ''}</button>`;
  }).join('');
  return `<section class="lv-pick"><h2>Which one is you?</h2>
    ${message ? `<p class="tn-notice" role="status">${esc(message)}</p>` : '<p class="muted">Pick your name to see your table each round. This phone remembers it.</p>'}
    <div class="lv-names">${names}</div></section>`;
}

function mineHtml() {
  const seat = live.players.findIndex((p) => p.id === me.player);
  const row = live.phase === 'setup' ? null : table(live).find((r) => r.id === me.player);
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
  const place = placesOf(live).find((p) => p.id === me.player);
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
  if (slot.winner !== me.player) {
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
  const note = message && !isTeam(live) ? `<p class="tn-notice" role="status">${esc(message)}</p>` : '';
  const score = turn(m, scoreOf(m));
  const side = mySide(m);
  const act = (what) => `data-act="${what}" data-match="${keyOf(m)}"`;
  if (me.pending && `${me.pending.round}:${me.pending.opponent}` === keyOf(m)) return `<div class="lv-result"><p><strong>Sending: ${words(me.pending.score)}…</strong></p><p class="muted">Keep this page open. It goes through as soon as there's a connection.</p></div>`;
  // Two of the people running it entered different scores, or players did before reporting was turned off
  if (m.other && (m.by === 'staff' || !live.reporting)) return `<div class="lv-result disputed">${note}<p><strong>Two different scores were entered</strong></p><p class="muted">The organizer will settle it.</p></div>`;
  if (!live.reporting || live.phase === 'done') return score ? `<div class="lv-result"><p><strong>Result: ${words(score)}</strong></p></div>` : '<p class="muted">Tell the organizer your result when you finish.</p>';
  if (!me.claimed) {
    return `<div class="lv-result">${score ? `<p><strong>Result: ${words(score)}</strong></p>` : ''}<p class="muted">Another phone already picked ${esc(nameOf(me.player))}, so this one can't report results. If that's you, ask the organizer to free the name.</p>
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
  const at = me.player == null ? null : seatOf(live, me.player);
  if (at || pods(live) === 1) {
    const pod = at ? at.team >> 1 : 0;
    return `${pods(live) > 1 ? `Pod ${pod + 1}, ` : ''}${podScore(live, pod).left ? `round ${podRound(live, pod)} of ${live.rounds}` : 'all played'}`.replace(/^[ra]/, (c) => c.toUpperCase());
  }
  return `${pods(live)} pods`;
}

/** The team, its score, who to play now, and the last result while it can still be changed here. */
function teamMineHtml() {
  const at = seatOf(live, me.player);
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
  const open = last && live.phase === 'playing' && live.reporting && me.claimed && (last.other || ['a', 'b'].includes(last.by)) && canStillReport(live, last.round, me.player) ? last : null;
  const myself = live.players.find((p) => p.id === me.player);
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
  const said = message ? `<p class="tn-notice" role="status">${esc(message)}</p>` : '';
  const rest = mine.filter((m) => m !== next && m !== open);
  const rows = rest.map((m) => {
    const won = walkover(live, m);
    const score = turn(m, scoreOf(m));
    const how = m.other ? 'being settled' : score ? `${score[0] > score[1] ? 'won' : score[0] < score[1] ? 'lost' : 'drew'} ${score[0]}-${score[1]}` : won === 'none' ? 'not played' : won ? (myself.dropped ? 'you left' : 'they left, 2-0') : 'to come';
    return `<li><span>Round ${m.round}</span><strong>${esc(nameOf(rivalOf(m)))}</strong><span>${how}</span></li>`;
  }).join('');
  return `${scoreHtml(live, pod, { me: at.team })}${said}${card(team + now)}
    ${open ? `<section class="lv-me lv-last"><h3>Round ${open.round} against ${esc(nameOf(rivalOf(open)))}</h3>${resultHtml(open, nameOf(rivalOf(open)))}</section>` : ''}
    ${rows ? `<section class="lv-history"><h3>Your ${next || open ? 'other ' : ''}matches</h3><ul>${rows}</ul></section>` : ''}`;
}

/** Every pod's score and matches, this player's own first. */
function podsHtml() {
  if (!live.matches.length) return later('The matches show up here when play starts.');
  const at = me.player == null ? null : seatOf(live, me.player);
  const mine = at ? at.team >> 1 : 0;
  const order = Array.from({ length: pods(live) }, (_, i) => i).sort((x, y) => (y === mine) - (x === mine) || x - y);
  const side = (m, id, won) => `<strong class="${won ? 'won' : ''} ${id === me.player ? 'me' : ''}">${esc(nameOf(id))}${!m.reported && live.players.find((p) => p.id === id).dropped ? '<small>left</small>' : ''}</strong>`;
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
  const r = table(live).find((x) => x.id === me.player);
  return `<section class="lv-history"><h3>Your ${live.playoff ? 'other ' : ''}matches${live.phase === 'done' || live.format === 'single' ? '' : ` <span class="muted">${r.points} points, ${r.wins}-${r.losses}-${r.draws}, ${ordinal(r.rank)}</span>`}</h3><ul>${rows.join('')}</ul></section>`;
}

function roundHtml() {
  if (!live.round) return later(live.format === 'single' ? 'The bracket shows up here.' : 'Round 1 pairings show up here.');
  const swiss = live.playoff ? live.playoff.from - 1 : live.round;
  const round = shownRound ?? live.round;
  const side = (m, id, won) => `<strong class="${won ? 'won' : ''} ${id === me.player ? 'me' : ''}">${esc(nameOf(id))}</strong>`;
  const rows = live.matches.filter((m) => m.round === round).map((m) => {
    if (m.seat_b == null) return `<li class="bye"><span class="lv-no"></span>${side(m, m.seat_a)}<span class="lv-score">bye</span><span></span></li>`;
    const score = m.other ? '<span class="lv-score" title="Two different scores were reported">being settled</span>'
      : `<span class="lv-score">${m.reported ? `${m.wins_a}-${m.wins_b}` : 'vs'}</span>`;
    return `<li class="${[m.seat_a, m.seat_b].includes(me.player) ? 'mine' : ''}"><span class="lv-no" aria-label="Table ${m.table}">${m.table}</span>${side(m, m.seat_a, m.wins_a > m.wins_b)}${score}${side(m, m.seat_b, m.wins_b > m.wins_a)}</li>`;
  }).join('');
  const chip = (r, label, on) => `<button type="button" class="btn btn-sm ${on ? 'btn-primary' : 'btn-secondary'}" data-act="round" data-round="${r}" aria-pressed="${on}">${label}</button>`;
  const rounds = swiss > (live.playoff ? 0 : 1) ? `<div class="lv-rounds" role="group" aria-label="Round">${live.playoff ? chip(live.round, 'Playoff', inBracket(live, round)) : ''}${Array.from({ length: swiss }, (_, i) => i + 1).map((r) => chip(r, `Round ${r}`, r === round)).join('')}</div>` : '';
  if (inBracket(live, round)) {
    return `${rounds}${championHtml(live)}${bracketHtml(live, { me: me.player })}
      ${winnerOf(live) != null && live.format !== 'single' ? `<h3 class="tn-part">Final places</h3>${placesHtml(live, { me: me.player })}` : ''}`;
  }
  return `${rounds}<ul class="lv-pairs"><li class="lv-pairs-head" aria-hidden="true"><span class="lv-no">Table</span></li>${rows}</ul>`;
}

// ---- Input ----------------------------------------------------------------------------------

root.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn || !live) return;
  switch (btn.dataset.act) {
    case 'tab': tab = btn.dataset.tab; shownRound = null; break;
    case 'round': shownRound = Number(btn.dataset.round); break;
    case 'pick':
      message = '';
      keep({ player: Number(btn.dataset.id), claimed: false, taken: null });
      if (live.reporting) act(claim);
      break;
    case 'claim': act(claim); return;
    case 'link': account('PUT', { player: me.player }); return;
    case 'unlink': account('DELETE'); return;
    case 'unpick': {
      const { claimed } = me;
      message = '';
      changing = null;
      keep({ player: null, claimed: false, pending: null, taken: null });
      if (claimed) act(async () => hear(await ask('/me', 'DELETE')));
      break;
    }
    case 'change': changing = btn.dataset.match; message = ''; break;
    case 'keep': changing = null; break;
    case 'score': {
      const [round, opponent] = btn.dataset.match.split(':').map(Number);
      changing = null;
      message = '';
      keep({ pending: { id: randomId(12), round, opponent, score: btn.dataset.score.split(',').map(Number) } });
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
    if (error.gone) { problem = 'gone'; live = null; } else fails = Math.max(1, fails);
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
