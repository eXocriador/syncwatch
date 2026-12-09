import { fetchJson, jsonBody } from './ui/util';

export type Visibility = 'PUBLIC' | 'PRIVATE';

export interface RoomSummary {
  id: string;
  name: string;
  playing: boolean;
  visibility: Visibility;
  hasPassword: boolean;
  updatedAt: string;
  owner: string | null;
  members: number;
}

export interface Invite {
  token: string;
  expiresAt: string;
}

export interface RoomInfo {
  id: string;
  name: string;
  videoUrl: string | null;
  visibility: Visibility;
  hasPassword: boolean;
  isOwner: boolean;
  invite: Invite | null;
}

export interface SubtitleTrack {
  src: string;
  label: string;
  language?: string;
  default?: boolean;
  type?: 'vtt' | 'srt';
}

export interface LibraryEntry {
  slug: string;
  title: string;
  video: string;
  poster: string | null;
  durationSec: number | null;
  deliveredAt: string | null;
  subtitles: SubtitleTrack[];
}

export interface LiveRoom {
  roomId: string;
  videoUrl: string | null;
  playing: boolean;
  position: number;
  users: { id: string; name: string; guest?: boolean }[];
}

export interface AdminData {
  counts: { accounts: number; messages: number };
  live: LiveRoom[];
  rooms: {
    id: string;
    name: string;
    videoUrl: string | null;
    visibility: Visibility;
    hasPassword: boolean;
    owner: string | null;
    members: number;
    messages: number;
    createdAt: string;
  }[];
}

export type JoinState =
  | { gone: true }
  | { to: string }
  | { room: { name: string; owner: string | null; needsPassword: boolean; watching: { id: string; name: string }[]; watchingCount: number } };

// Sign-in: the token form posts here; the provider's sign-in is a plain navigation (boot.auth.start).
export const account = {
  signIn: (token: string) => fetchJson<{ success: true }>('/api/account/sign-in/token', jsonBody({ token })),
  signOut: () => fetchJson<unknown>('/api/account/sign-out', jsonBody({})),
};

const send = <T>(url: string, body: unknown, method = 'POST') => fetchJson<T>(url, jsonBody(body, method));

export const api = {
  rooms: () => fetchJson<{ open: RoomSummary[]; joined: string[] }>('/api/rooms'),
  createRoom: (name: string, visibility: Visibility, password: string) => send<{ id: string }>('/api/rooms', { name, visibility, password }),
  profile: () => fetchJson<{ rooms: RoomSummary[]; stats: { messages: number; owned: number; since: string | null } }>('/api/profile'),
  room: (id: string) => fetchJson<{ room: RoomInfo } | { gate: 'password'; name: string }>(`/api/rooms/${encodeURIComponent(id)}`),
  unlock: (id: string, password: string, invite?: string) => send<{ id: string }>(`/api/rooms/${encodeURIComponent(id)}/unlock`, { password, invite }),
  saveAccess: (id: string, body: { visibility: Visibility; password: string; clearPassword: boolean }) =>
    send<{ ok: true }>(`/api/rooms/${encodeURIComponent(id)}/access`, body, 'PUT'),
  newInvite: (id: string, ttl: string) => send<Invite>(`/api/rooms/${encodeURIComponent(id)}/invite`, { ttl }),
  revokeInvites: (id: string) => send<{ ok: true }>(`/api/rooms/${encodeURIComponent(id)}/invite`, {}, 'DELETE'),
  join: (token: string) => send<JoinState>(`/api/join/${encodeURIComponent(token)}`, {}),
  joinAsGuest: (token: string, name: string, password: string) => send<{ roomId: string }>(`/api/join/${encodeURIComponent(token)}/guest`, { name, password }),
  leaveAsGuest: () => send<{ ok: true }>('/api/guest/leave', {}),
  watch: (id: string) => fetchJson<{ to: string } | { room: RoomInfo }>(`/api/watch/${encodeURIComponent(id)}`),
  library: () => fetchJson<LibraryEntry[]>('/api/library'),
  admin: () => fetchJson<AdminData>('/api/admin'),
  deleteRoom: (id: string) => send<{ ok: boolean }>(`/api/admin/rooms/${encodeURIComponent(id)}`, {}, 'DELETE'),
  upload: (file: File) =>
    fetchJson<{ url: string }>('/api/upload', {
      method: 'POST',
      body: file,
      headers: { 'content-type': file.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name) },
    }),
};
