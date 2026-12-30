import net from 'net';

/** Who a request comes from, for rate limits. One IPv6 customer has a whole /64, so that counts as one. */
export function clientKey(req) {
  const ip = String(req.ip || '');
  if (!net.isIPv6(ip) || ip.includes('.')) return ip;
  const [head, tail = ''] = ip.split('::');
  const groups = head ? head.split(':') : [];
  if (ip.includes('::')) while (groups.length + (tail ? tail.split(':').length : 0) < 8) groups.push('0');
  return [...groups, ...(tail ? tail.split(':') : [])].slice(0, 4).join(':');
}

/**
 * TRUST_PROXY for Express: how many reverse proxies are in front (usually 1), or their addresses.
 * "true" is refused: it would let any visitor pick their own address.
 */
export function trustProxy(value = process.env.TRUST_PROXY) {
  const v = String(value ?? '').trim();
  if (!v || v === '0' || v.toLowerCase() === 'false') return false;
  if (/^\d+$/.test(v)) return Number(v);
  if (v.toLowerCase() === 'true') {
    console.warn('⚠️  TRUST_PROXY=true would trust an address anyone can fake. Using 1 (one proxy) instead.');
    return 1;
  }
  return v;
}
