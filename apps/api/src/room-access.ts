import { comparePassword } from './password.js';
import { createAttemptLimiter, type Throttle } from './ratelimit.js';

// Three ways into a room: create it, it is PUBLIC, or an active invite (/join/<token>). A room password is a
// second gate on top of whichever applies, for guests too. Membership is the durable result the socket checks.

export type EntryVerdict = { kind: 'member' } | { kind: 'denied' } | { kind: 'needs-password' } | { kind: 'may-join' };

export function evaluateEntry(room: { visibility: string; passwordHash: string | null }, isMember: boolean, inviteActive: boolean): EntryVerdict {
  if (isMember) return { kind: 'member' };
  const reachable = room.visibility === 'PUBLIC' || inviteActive;
  if (!reachable) return { kind: 'denied' };
  return room.passwordHash ? { kind: 'needs-password' } : { kind: 'may-join' };
}

// Per person per room: a short secret behind an unlimited guessing loop is worse than none.
const roomPassword = createAttemptLimiter(8, 5 * 60 * 1000);

export function throttleState(key: string): Throttle {
  return roomPassword.state(key);
}

export async function checkRoomPassword(key: string, hash: string, candidate: string): Promise<boolean> {
  const ok = await comparePassword(candidate, hash);
  if (ok) roomPassword.clear(key);
  else roomPassword.note(key);
  return ok;
}
