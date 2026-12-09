import type { GuestRow, GuestStore, InviteRow } from '../guest.js';

/** The guest half of `store.ts` in memory: the same questions, answered from arrays. */
export function memoryGuestStore() {
  const invites: (InviteRow & { passwordHash: string | null })[] = [];
  const guests: Omit<GuestRow, 'invite'>[] = [];
  let seq = 0;

  const store: GuestStore = {
    inviteByToken: async (token) => {
      const invite = invites.find((i) => i.token === token);
      return invite ? { ...invite, room: { passwordHash: invite.passwordHash } } : null;
    },
    guestByTokenHash: async (hash) => {
      const guest = guests.find((g) => g.tokenHash === hash);
      if (!guest) return null;
      const invite = invites.find((i) => i.id === guest.inviteId)!;
      return { ...guest, invite: { revokedAt: invite.revokedAt } };
    },
    countLiveGuests: async (inviteId, now) => guests.filter((g) => g.inviteId === inviteId && g.expiresAt > now).length,
    createGuest: async (data) => {
      const guest = { id: `g${(seq += 1)}`, ...data };
      guests.push(guest);
      return { id: guest.id, roomId: guest.roomId, inviteId: guest.inviteId, name: guest.name, expiresAt: guest.expiresAt };
    },
  };

  function addInvite(roomId: string, opts: { token?: string; expiresAt?: Date; passwordHash?: string | null } = {}) {
    const invite = {
      id: `i${(seq += 1)}`,
      roomId,
      token: opts.token ?? `invite-token-${roomId}-${seq}-padding`,
      expiresAt: opts.expiresAt ?? new Date(Date.now() + 7 * 864e5),
      revokedAt: null as Date | null,
      passwordHash: opts.passwordHash ?? null,
    };
    invites.push(invite);
    return invite;
  }

  return { store, invites, guests, addInvite };
}
