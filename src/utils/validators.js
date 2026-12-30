/** Validate email format. The length check comes first: the pattern is slow on very long input. */
export function isValidEmail(email) {
  return typeof email === 'string' && email.length <= 254 && /^[^\s@<>"'`\\]+@[^\s@<>"'`\\]+\.[^\s@<>"'`\\]+$/.test(email);
}

/** 3-20 characters, alphanumeric and underscores only */
export function isValidUsername(username) {
  return typeof username === 'string' && /^[a-zA-Z0-9_]{3,20}$/.test(username);
}

/** Why a new password won't do, or null. bcrypt ignores everything after 72 bytes. */
export function passwordProblem(password) {
  if (typeof password !== 'string' || password.length < 8) return 'Password must be at least 8 characters long.';
  if (Buffer.byteLength(password) > 72) return 'Password must be at most 72 characters long.';
  return null;
}

export function sanitizeInput(input) {
  return typeof input === 'string' ? input.trim() : input;
}
