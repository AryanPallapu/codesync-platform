import { createHash, randomBytes } from 'node:crypto';

export const newToken = (): string => randomBytes(32).toString('base64url');

/** Tokens carry 256 random bits, so a fast unsalted hash is enough. */
export const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('base64url');
