/**
 * Sharing a tournament: the public link with its QR code (drawn here, nothing is sent anywhere), a
 * full-screen code to show the room, whether players may report results, and freeing picked names.
 */
import { esc } from '../utils/escape.js';
import * as store from '../services/tournamentStore.js';
import { openDialogs } from './tournamentDialogs.js';
import { confirmDialog, copyText, showToast } from '../utils/ui.js';

const urlOf = (token) => `${window.location.origin}/t/${token}`;
const onlyHere = () => /^(localhost|127\.|\[::1\])/.test(window.location.hostname);

async function qrSvg(text) {
  const { default: qrcode } = await import('qrcode-generator');
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  const size = qr.getModuleCount();
  let path = '';
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (qr.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
  // Black on white whatever the theme, with the empty border scanners need
  return `<svg class="tn-qr" viewBox="-4 -4 ${size + 8} ${size + 8}" role="img" aria-label="QR code for the tournament page" shape-rendering="crispEdges"><path fill="#fff" d="M-4-4h${size + 8}v${size + 8}h-${size + 8}z"/><path fill="#000" d="${path}"/></svg>`;
}

/** The code as large as the screen allows, for a projector, a TV or a phone held up. */
function showRoom(name, url, qr, why) {
  const el = document.createElement('div');
  el.className = 'tn-room';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Scan to join');
  el.innerHTML = `<h1>${esc(name)}</h1>${qr}<p>${why}</p><p class="tn-room-url">${esc(url.replace(/^https?:\/\//, ''))}</p>
    <button type="button" class="btn btn-secondary">Close</button>`;
  const close = () => {
    el.remove();
    document.removeEventListener('keydown', onKey, true);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  };
  const onKey = (e) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    close();
  };
  el.querySelector('button').addEventListener('click', close);
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(el);
  el.querySelector('button').focus();
  el.requestFullscreen?.().catch(() => {});
}

/** The open tournament's link, for openShare. */
export const tournamentLink = { word: 'tournament', share: (...args) => store.share(...args), info: () => store.current().data, note: '' };

/**
 * `of` says whose link: { word, share(method, body, path), info() -> { name, players }, note: a line of HTML,
 * scan: what the room scans the code for }.
 * `onChange` runs when sharing was turned on or off, or its settings changed.
 */
export async function openShare({ onChange, of = tournamentLink }) {
  let state = await of.share();
  onChange();
  let qr = state.token ? await qrSvg(urlOf(state.token)) : '';
  const overlay = document.createElement('div');
  overlay.className = 'modal';
  document.body.appendChild(overlay);

  const draw = () => {
    const url = urlOf(state.token);
    const { players } = of.info();
    const picked = players.filter((p) => state.picked.includes(p.id));
    const menuOpen = overlay.querySelector('.tn-more')?.open;
    overlay.innerHTML = `<div class="modal-content modal-sm tn-share" role="dialog" aria-label="Share this ${of.word}">
      <h2>Share this ${of.word}</h2>${of.note}
      ${state.token ? `
        ${onlyHere() ? '<p class="tn-notice">This address only works on this computer. Open Deck Lotus by its network address to share it.</p>' : ''}
        ${qr}
        <p class="tn-share-url">${esc(url)}</p>
        <div class="tn-share-main">
          <button type="button" class="btn btn-primary" data-do="room">Show to the room</button>
          <button type="button" class="btn btn-secondary" data-do="copy">Copy link</button>
        </div>
        <label class="tn-share-switch"><span>Players report their own results<small>They pick their name on their phone. You can correct any result, and you're told when two players disagree.</small></span>
          <span class="toggle-switch"><input type="checkbox" data-do="reporting" ${state.reporting ? 'checked' : ''}><span class="toggle-slider"></span></span></label>
        ${state.names ? `<div class="tn-picked"><h3>Names picked <span class="muted">${picked.length} of ${players.length}</span></h3>
          ${picked.length ? `<p class="muted">Someone took the wrong name? Free it so the right person can pick it.</p>
          <ul>${picked.map((p) => `<li><span>${esc(p.name)}</span><button type="button" class="btn btn-ghost btn-sm" data-do="free" data-id="${p.id}">Free</button></li>`).join('')}</ul>` : '<p class="muted">Nobody yet.</p>'}</div>` : ''}
        <div class="tn-share-foot">
          <details class="tn-more" ${menuOpen ? 'open' : ''}><summary class="btn btn-ghost">More</summary>
            <button type="button" class="btn btn-ghost" data-do="replace">Replace the link</button>
            <button type="button" class="btn btn-ghost" data-do="off">Turn off the link</button></details>
          <button type="button" class="btn btn-secondary" data-do="close">Done</button>
        </div>`
    : `<p>Players scan a code to see their table, the clock and the standings on their own phone. No account needed.</p>
        <p class="muted">Anyone with the link can see the players' names and results. You can turn it off at any time.</p>
        <div class="tn-share-foot"><button type="button" class="btn btn-ghost" data-do="close">Cancel</button>
          <button type="button" class="btn btn-primary" data-do="on">Turn on the link</button></div>`}
    </div>`;
  };
  const set = async (method, body, path) => {
    const before = state.token;
    state = await of.share(method, body, path);
    if (state.token && state.token !== before) qr = await qrSvg(urlOf(state.token));
    draw();
    onChange();
  };
  // Names come in while this is open
  const watch = setInterval(async () => {
    if (!state.token || document.visibilityState !== 'visible') return;
    const next = await of.share().catch(() => null);
    if (next && overlay.isConnected && next.token === state.token && JSON.stringify(next) !== JSON.stringify(state)) { state = next; draw(); }
  }, 4000);
  const close = () => {
    clearInterval(watch);
    openDialogs.delete(close);
    document.removeEventListener('keydown', onKey);
    overlay.remove();
  };
  openDialogs.add(close);
  const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.confirm-dialog')) close(); };
  document.addEventListener('keydown', onKey);
  overlay.addEventListener('click', async (e) => {
    if (e.target === overlay) { close(); return; }
    const what = e.target.closest('[data-do]');
    if (!what) return;
    try {
      switch (what.dataset.do) {
        case 'close': close(); break;
        case 'on': await set('PUT', { on: true }); break;
        case 'room': showRoom(of.info().name || of.word[0].toUpperCase() + of.word.slice(1), urlOf(state.token), qr, of.scan ?? 'Scan for pairings, standings and the clock'); break;
        case 'copy': showToast(...(await copyText(urlOf(state.token)) ? ['Link copied'] : ["Couldn't copy. Select the address instead", 'error'])); break;
        case 'reporting': await set('PUT', { reporting: what.checked }); break;
        case 'free': await set('DELETE', undefined, `/names/${what.dataset.id}`); break;
        case 'replace':
          if (await confirmDialog({ title: 'Replace the link?', message: 'The old link and code stop working at once. Players scan the new one and pick their name again.', confirmText: 'Replace' })) await set('PUT', { replace: true });
          break;
        case 'off':
          if (await confirmDialog({ title: 'Turn off the link?', message: 'Phones that have it open stop getting updates at once.', confirmText: 'Turn off', danger: true })) await set('PUT', { on: false });
          break;
        default:
      }
    } catch (error) {
      draw();
      showToast(error.status ? error.message : 'No connection. Try again in a moment', 'error');
    }
  });
  draw();
}
