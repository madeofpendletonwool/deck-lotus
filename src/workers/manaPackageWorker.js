/**
 * Builds mana base packages (shared/manaPackages.js) off the main thread: a five-color deck takes
 * a few seconds of scoring, which would otherwise stall every other request.
 */
import { parentPort, workerData } from 'worker_threads';
import { buildManaPackages } from '../../shared/manaPackages.js';

try {
  parentPort.postMessage({ result: buildManaPackages(workerData) });
} catch (error) {
  parentPort.postMessage({ error: error.message || String(error) });
}
