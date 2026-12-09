import { describe, expect, it } from 'vitest';
import { comparePassword, hashPassword } from './password.js';

describe('room password', () => {
  it('round-trips and refuses a wrong or foreign hash', async () => {
    const hash = await hashPassword('popcorn');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(await comparePassword('popcorn', hash)).toBe(true);
    expect(await comparePassword('Popcorn', hash)).toBe(false);
    expect(await comparePassword('popcorn', '$2b$10$bcryptlookingvalue')).toBe(false);
  });
});
