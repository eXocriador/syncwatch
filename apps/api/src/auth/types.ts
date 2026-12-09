export const LEVELS = ['owner', 'admin', 'member'] as const;
export type Level = (typeof LEVELS)[number];
export const isLevel = (v: unknown): v is Level => (LEVELS as readonly unknown[]).includes(v);

export interface Principal {
  sessionId: string;
  userId: string;
  sub: string;
  email: string;
  name: string | null;
  level: Level;
}

/** `unavailable`: the provider has not confirmed the session for 12 h; the page says so instead of a sign-in loop. */
export type SignInState = 'ok' | 'unavailable';

export const isAdmin = (p: Pick<Principal, 'level'>): boolean => p.level === 'owner' || p.level === 'admin';
