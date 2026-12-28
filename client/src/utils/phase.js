/**
 * Whether this server is connected to Phase, loaded once after sign-in. Off (and invisible)
 * unless the server says otherwise. Markup shows and hides itself with classes:
 *
 *   <a class="phase-only">      shown only with Phase configured
 *   <a class="phase-sim-only">  shown only with the simulation runner configured
 *
 * Code that builds markup should check phaseEnabled() / phaseSimEnabled() and build nothing.
 */
import api from '../services/api.js';

let status = { enabled: false };

export const phaseEnabled = () => status.enabled === true;
export const phaseSimEnabled = () => phaseEnabled() && status.features?.simulations === true;
/** Phase's address with no trailing slash, or null. */
export const phaseUrl = () => (phaseEnabled() ? status.url : null);

/** Never throws: an older server or a failed request means "off". */
export async function loadPhaseStatus() {
  try {
    status = (await api.request('/phase/status')) || { enabled: false };
  } catch {
    status = { enabled: false };
  }
  document.body.classList.toggle('phase-on', phaseEnabled());
  document.body.classList.toggle('phase-sim-on', phaseSimEnabled());
  return status;
}
