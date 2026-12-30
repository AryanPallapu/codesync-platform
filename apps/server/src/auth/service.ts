import { randomInt, randomUUID } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import type { User } from '@codesync/shared';
import { and, eq, gt, lt, sql } from 'drizzle-orm';
import { isUniqueViolation, type Db } from '../db/client.ts';
import { sessions, users } from '../db/schema.ts';
import { conflict, unauthorized } from '../lib/errors.ts';
import { hashToken, newToken } from '../lib/tokens.ts';

export const SESSION_SECONDS = 14 * 24 * 60 * 60;

/** Verified against when an email is unknown, so both cases take equally long. */
const DECOY = await hash('no account has this password');

const publicUser = { id: users.id, email: users.email, name: users.name };

export class AuthService {
  constructor(private readonly db: Db) {}

  async register(input: { email: string; name: string; password: string }): Promise<User> {
    const passwordHash = await hash(input.password);
    try {
      const [user] = await this.db
        .insert(users)
        .values({ email: input.email, name: input.name, passwordHash })
        .returning(publicUser);
      return user!;
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict('An account with this email already exists');
      throw error;
    }
  }

  /** An account nobody can sign in to again: its password is random and never shown. */
  async createGuest(): Promise<User> {
    return this.register({
      email: `${randomUUID()}@guest.invalid`,
      name: `Guest ${randomInt(100, 1000)}`,
      password: newToken(),
    });
  }

  async authenticate(email: string, password: string): Promise<User> {
    const [found] = await this.db
      .select({ ...publicUser, passwordHash: users.passwordHash })
      .from(users)
      .where(eq(sql`lower(${users.email})`, email));
    const valid = await verify(found?.passwordHash ?? DECOY, password);
    if (!found || !valid) throw unauthorized('Email or password is incorrect');
    return { id: found.id, email: found.email, name: found.name };
  }

  /** Returns the raw token. It exists only in the caller's cookie. */
  async startSession(userId: string): Promise<string> {
    const token = newToken();
    await this.db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
    await this.db.insert(sessions).values({
      tokenHash: hashToken(token),
      userId,
      expiresAt: new Date(Date.now() + SESSION_SECONDS * 1000),
    });
    return token;
  }

  async userForSession(token: string | undefined): Promise<User | null> {
    if (!token) return null;
    const [user] = await this.db
      .select(publicUser)
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, new Date())));
    return user ?? null;
  }

  async endSession(token: string | undefined): Promise<void> {
    if (token) await this.db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
  }
}
