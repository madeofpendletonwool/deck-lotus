/**
 * The Content-Security-Policy: the browser runs the app's own script files and nothing else, so text
 * that slips into a page as HTML can't run. index.html has one inline script (it sets the theme before
 * the first paint), allowed by its hash.
 */
import crypto from 'crypto';
import { readFileSync } from 'fs';

const INDEX = new URL('../../client/dist/index.html', import.meta.url);

export function inlineScriptHashes(html) {
  return [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .map(([, code]) => `'sha256-${crypto.createHash('sha256').update(code).digest('base64')}'`);
}

export function contentPolicy(readIndex = () => readFileSync(INDEX, 'utf8')) {
  let hashes = [];
  try {
    hashes = inlineScriptHashes(readIndex());
  } catch {
    // No build here: the API on its own, in development
  }
  return {
    useDefaults: false, // the defaults upgrade http to https, which breaks a plain http LAN install
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", ...hashes],
      styleSrc: ["'self'", "'unsafe-inline'"],
      fontSrc: ["'self'", 'data:'],
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
      connectSrc: ["'self'", 'https://api.scryfall.com', 'https://*.scryfall.io'],
      workerSrc: ["'self'", 'blob:'],
      objectSrc: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'self'"],
      frameAncestors: ["'self'"],
    },
  };
}
