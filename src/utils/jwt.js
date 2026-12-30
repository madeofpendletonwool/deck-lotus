import jwt from 'jsonwebtoken';

// Every placeholder our docs and example files have used, and anything else that reads like one
const PLACEHOLDER = /change[-_ ]?(this|me)|replace[-_ ]?(this|me|with)|your[-_ ](super[-_ ])?secret|long[-_ ]random[-_ ]secret/i;

const JWT_SECRET = process.env.JWT_SECRET;

// A missing or published-default secret lets anyone forge tokens for any user, so refuse to start
if (!JWT_SECRET || PLACEHOLDER.test(JWT_SECRET) || JWT_SECRET.length < 32) {
  console.error('FATAL: JWT_SECRET must be a random value of at least 32 characters, not an example from the docs.');
  console.error('Make one with `openssl rand -hex 32` and restart. Everyone will need to sign in again.');
  process.exit(1);
}
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';
const JWT_REFRESH_EXPIRES_IN = process.env.JWT_REFRESH_EXPIRES_IN || '30d';

/**
 * Generate access token
 */
export function generateAccessToken(payload) {
  return jwt.sign({ ...payload, type: 'access' }, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
}

/**
 * Generate refresh token
 */
export function generateRefreshToken(payload) {
  return jwt.sign({ ...payload, type: 'refresh' }, JWT_SECRET, { expiresIn: JWT_REFRESH_EXPIRES_IN });
}

/**
 * Verify and decode token
 */
export function verifyToken(token) {
  try {
    return jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
  } catch (error) {
    return null;
  }
}

/**
 * Generate both access and refresh tokens
 */
export function generateTokens(payload) {
  return {
    accessToken: generateAccessToken(payload),
    refreshToken: generateRefreshToken(payload),
  };
}
