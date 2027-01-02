/**
 * The price source of the request being handled. Prices are read deep inside many services, so the
 * source travels with the request instead of through every function's arguments.
 *
 * Only a request that names a source gets one other than the default. The web client, the MCP server
 * and the Android app name the account's; an API key that says nothing keeps getting dollars. The
 * response names the source used, so a caller can tell a misspelt one from the one it asked for.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { PRICE_SOURCE_HEADER, priceSource } from '../../shared/priceSources.js';

const storage = new AsyncLocalStorage();

/** The current source ({ id, currency, providers }); the default outside a request. */
export const currentPriceSource = () => storage.getStore() || priceSource();

/** Run fn with prices from this source, whatever the request asked for. */
export const withPriceSource = (id, fn) => storage.run(priceSource(id), fn);

export function priceSourceFromRequest(req, res, next) {
  withPriceSource(req.get(PRICE_SOURCE_HEADER), () => {
    res.set(PRICE_SOURCE_HEADER, currentPriceSource().id);
    next();
  });
}
