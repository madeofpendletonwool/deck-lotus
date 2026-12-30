/**
 * Keeping outbound notification requests off private networks. A user who can add a webhook
 * could otherwise make the server call its own admin endpoints, the router, or cloud metadata.
 * Self-hosters often want LAN targets (Home Assistant, a local ntfy), so an admin can allow them.
 *
 * The check runs twice: on the URL when a channel is saved (a literal private IP or localhost is
 * refused up front), and on every resolved address at connect time (see guardedLookup in
 * notificationChannelService), so a public name that later resolves to 10.0.0.5 is refused too.
 */
import net from 'net';

function ipv4ToInt(ip) {
  return ip.split('.').reduce((n, part) => (n << 8) + Number(part), 0) >>> 0;
}

const V4_BLOCKS = [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, cloud metadata
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15], // benchmarking
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
].map(([base, bits]) => [ipv4ToInt(base), bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0]);

function isPrivateV4(ip) {
  const n = ipv4ToInt(ip);
  return V4_BLOCKS.some(([base, mask]) => ((n & mask) >>> 0) === base);
}

/** Expand an IPv6 address to its eight 16-bit groups. */
function v6Groups(ip) {
  let addr = ip.toLowerCase().split('%')[0];
  // An embedded IPv4 tail (::ffff:1.2.3.4) becomes two groups
  const v4 = addr.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const n = ipv4ToInt(v4[1]);
    addr = addr.slice(0, -v4[1].length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head, tail] = addr.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined && tail ? tail.split(':') : [];
  const fill = addr.includes('::') ? new Array(8 - h.length - t.length).fill('0') : [];
  return [...h, ...fill, ...t].map((g) => parseInt(g || '0', 16));
}

function isPrivateV6(ip) {
  const g = v6Groups(ip);
  if (g.length !== 8) return true;
  const allZeroUntil = (i) => g.slice(0, i).every((x) => x === 0);
  if (allZeroUntil(8)) return true; // ::
  if (allZeroUntil(7) && g[7] === 1) return true; // ::1
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible: judge the IPv4 part
  if (allZeroUntil(4) && g[4] === 0xffff && g[5] === 0) return true; // IPv4-translated
  if (allZeroUntil(5) && (g[5] === 0xffff || g[5] === 0)) {
    const v4 = `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
    return isPrivateV4(v4);
  }
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local, long retired
  if (g[0] === 0x2002) return true; // 6to4 and Teredo wrap an IPv4 address
  if (g[0] === 0x2001 && g[1] === 0) return true;
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0x64 && g[1] === 0xff9b) return true; // NAT64 can reach private v4
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  return false;
}

/** Is this IP address loopback, private, link-local, or otherwise not on the public internet? */
export function isPrivateAddress(ip) {
  const kind = net.isIP(String(ip || ''));
  if (kind === 4) return isPrivateV4(ip);
  if (kind === 6) return isPrivateV6(ip);
  return true; // not an address at all: refuse
}

const LOCAL_NAMES = /^(localhost|localhost\.localdomain|ip6-localhost|ip6-loopback)$|\.(localhost|local|internal|lan|home\.arpa)$/i;

/**
 * Check a target URL before saving it. Returns { ok: true, url } or { ok: false, error }.
 * With allowPrivate the address checks are skipped, but the scheme still must be http(s).
 */
export function checkTargetUrl(raw, { allowPrivate = false } = {}) {
  let url;
  try {
    url = new URL(String(raw || '').trim());
  } catch {
    return { ok: false, error: 'That is not a valid URL' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, error: 'Only http:// and https:// URLs are supported' };
  }
  if (url.username || url.password) {
    return { ok: false, error: 'Put credentials in the channel settings, not in the URL' };
  }
  if (!allowPrivate) {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && isPrivateAddress(host)) {
      return { ok: false, error: 'Private and local network addresses are blocked. An admin can allow them in Settings.' };
    }
    if (LOCAL_NAMES.test(host) || (!net.isIP(host) && !host.includes('.'))) {
      return { ok: false, error: 'Local host names are blocked. An admin can allow private network targets in Settings.' };
    }
  }
  return { ok: true, url: url.toString() };
}
