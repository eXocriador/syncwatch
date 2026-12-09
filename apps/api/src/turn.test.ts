import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseTurnUrls, turnCredentials } from './turn.js';

describe('turnCredentials', () => {
  it('follows the coturn REST scheme: expiry:user, base64 HMAC-SHA1', () => {
    const c = turnCredentials({ secret: 's3cret', urls: ['turn:h:3478'], ttlSec: 60 }, 'u:1', 1_000_500);
    expect(c.username).toBe('1060:u_1');
    expect(c.credential).toBe(createHmac('sha1', 's3cret').update('1060:u_1').digest('base64'));
    expect(c.expiresAt).toBe(1060);
  });
});

describe('parseTurnUrls', () => {
  it('keeps turn: and turns: urls only', () => {
    expect(parseTurnUrls(' turn:a.b:3478?transport=udp, turn:a.b:3478?transport=tcp,turns:a.b:443 ')).toEqual([
      'turn:a.b:3478?transport=udp',
      'turn:a.b:3478?transport=tcp',
      'turns:a.b:443',
    ]);
    expect(parseTurnUrls('stun:a.b:3478,https://x,turn:a b,')).toEqual([]);
    expect(parseTurnUrls(undefined)).toEqual([]);
  });
});
