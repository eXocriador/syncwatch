import { describe, expect, it } from 'vitest';
import { principalOf } from './auth.js';

const base = { sessionId: 's', userId: 'u1', sub: 'sub1', email: 'Ann@Example.com', name: null, level: 'member' as const };

describe('principal', () => {
  it('admin is the sign-in level, never an address', () => {
    expect(principalOf(base).admin).toBe(false);
    expect(principalOf({ ...base, level: 'admin' }).admin).toBe(true);
    expect(principalOf({ ...base, level: 'owner' }).admin).toBe(true);
  });
  it('keeps users.id as id and names the person', () => {
    expect(principalOf(base)).toMatchObject({ id: 'u1', userId: 'u1', name: 'Ann' });
  });
  it('the library follows the level: owner and admin yes, member no', () => {
    expect(principalOf(base).library).toBe(false);
    expect(principalOf({ ...base, level: 'admin' }).library).toBe(true);
    expect(principalOf({ ...base, level: 'owner' }).library).toBe(true);
  });
  it('without a library nobody is a library member', () => {
    expect(principalOf({ ...base, level: 'owner' }, false).library).toBe(false);
  });
});
