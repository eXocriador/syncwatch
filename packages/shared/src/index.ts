// Shared by the socket server and the room page: reactions and voice.

export const REACTION_EMOJIS = ['❤️', '😂', '😮', '🔥', '👏', '😢', '😴', '🍿'] as const;

/** Per person (all of their tabs together), not per socket. */
export const REACTION_LIMIT = { count: 8, windowMs: 5_000 };

/** A full mesh: every speaker uploads one stream per other peer, so 6 means 5 uploads each. */
export const VOICE_CAP = 6;

export interface VoicePeer {
  sid: string;
  userId: string;
  name: string;
  guest?: boolean;
  muted: boolean;
}

export interface Reaction {
  id: string;
  emoji: string;
  by: string;
}

export type VoiceSignal =
  | { type: 'offer' | 'answer'; sdp: string }
  | { type: 'candidate'; candidate: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null } };

export type VoiceError = 'full' | 'not-in-room';

export type TurnReply =
  | { iceServers: Array<{ urls: string[]; username: string; credential: string }>; expiresAt: number }
  | { error: 'not-in-voice' | 'off' | 'busy' };
