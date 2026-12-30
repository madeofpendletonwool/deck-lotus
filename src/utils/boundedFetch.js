/**
 * GET from a site we picked, on the user's say-so. The time limit covers the whole answer, not just
 * its headers; the size is capped; and redirects only go to https addresses on the same site.
 */
const siteOf = (host) => host.split('.').slice(-2).join('.');

export async function fetchText(url, { headers = {}, timeoutMs = 15_000, maxBytes = 10 * 1024 * 1024 } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  const site = siteOf(new URL(url).hostname);
  let at = url;
  for (let hop = 0; ; hop++) {
    const res = await fetch(at, { headers, redirect: 'manual', signal });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      await res.body?.cancel();
      const next = new URL(res.headers.get('location'), at);
      if (hop >= 3 || next.protocol !== 'https:' || siteOf(next.hostname) !== site) throw new Error('it redirected somewhere unexpected');
      at = next.toString();
      continue;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body || []) {
      size += chunk.length;
      if (size > maxBytes) throw new Error('the answer was too large');
      chunks.push(chunk);
    }
    return { status: res.status, ok: res.ok, contentType: res.headers.get('content-type') || '', body: Buffer.concat(chunks).toString('utf8') };
  }
}
