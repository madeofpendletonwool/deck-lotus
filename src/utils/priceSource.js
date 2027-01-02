/**
 * The price source of the request being handled. Prices are read deep inside many services, so the
 * source travels with the request instead of through every function's arguments.
 *
 * Only a request that names a source gets one other than the default. The web client does; API keys,
 * the MCP server and the Android app don't, and they label every price as dollars.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { PRICE_SOURCE_HEADER, priceSource } from '../../shared/priceSources.js';

const storage = new AsyncLocalStorage();

/** The current source ({ id, currency, providers }); the default outside a request. */
export const currentPriceSource = () => storage.getStore() || priceSource();

/** Run fn with prices from this source, whatever the request asked for. */
export const withPriceSource = (id, fn) => storage.run(priceSource(id), fn);

export function priceSourceFromRequest(req, res, next) {
  withPriceSource(req.get(PRICE_SOURCE_HEADER), next);
}
