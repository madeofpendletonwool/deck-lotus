/**
 * Encrypt a token so it can be shown to its owner again (Settings → MCP server), without keeping
 * it readable at rest. AES-256-GCM with a key derived from a server secret (JWT_SECRET).
 *
 * Stored form: "v1:<iv>:<tag>:<ciphertext>", each part base64url.
 */
import crypto from 'crypto';

const keyFrom = (secret) => crypto.createHash('sha256').update(`deck-lotus mcp-token v1\0${secret}`).digest();

export function encryptToken(token, secret) {
  if (!secret) throw new Error('No secret to encrypt the token with');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyFrom(secret), iv);
  const data = Buffer.concat([cipher.update(String(token), 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), data].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join(':');
}

/** The token, or null when it can't be read (no value, another secret, tampered). */
export function decryptToken(stored, secret) {
  if (!stored || !secret) return null;
  const [version, iv, tag, data] = String(stored).split(':');
  if (version !== 'v1' || !iv || !tag || !data) return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyFrom(secret), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
