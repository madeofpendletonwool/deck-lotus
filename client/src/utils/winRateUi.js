/**
 * The win-rate cell used by cube event results and deck play logs: the rate as a number and a
 * dot, its 95% interval as a bar, and a tick at the rate you'd expect by chance (50% head to
 * head, 25% in a four-player pod).
 */
import { isThin } from '../../../shared/winRates.js';

const pct = (x, digits = 0) => (x == null ? '–' : `${(x * 100).toFixed(digits)}%`);

/**
 * @param r     a finished record ({ rate, low, high, n })
 * @param lo,hi the range the track covers
 * @param par   the chance rate, where the tick goes and what "better" and "worse" are measured against
 * @param unit  what n counts ('matches', 'games')
 * @param greyThin grey the cell out when the sample is too small to mean much
 */
export function intervalCell(r, { lo = 0.2, hi = 0.8, par = 0.5, unit = 'matches', greyThin = false } = {}) {
  if (!r || !r.n) return '<td class="ev-int muted">–</td>';
  const pos = (x) => `${Math.max(0, Math.min(100, ((x - lo) / (hi - lo)) * 100))}%`;
  const n = Number.isInteger(r.n) ? r.n : r.n.toFixed(1);
  const dir = r.low > par ? 'up' : r.high < par ? 'down' : '';
  const thin = greyThin && isThin(r);
  const parNote = par === 0.5 ? '' : ` · ${pct(par)} is par`;
  return `<td class="ev-int${thin ? ' ev-int-thin' : ''}" title="${pct(r.rate, 1)} · 95% interval ${pct(r.low)}–${pct(r.high)} · ${n} ${unit}${parNote}${thin ? ' · too few to tell' : ''}">
    <span class="ev-int-val" data-dir="${dir}">${pct(r.rate, 1)}</span>
    <span class="ev-int-track"><span class="ev-int-mid" style="left:${pos(par)}"></span><span class="ev-int-bar" style="left:${pos(r.low)};right:calc(100% - ${pos(r.high)})"></span><span class="ev-int-dot" style="left:${pos(r.rate)}"></span></span>
    <span class="ev-int-n">${n}</span></td>`;
}
