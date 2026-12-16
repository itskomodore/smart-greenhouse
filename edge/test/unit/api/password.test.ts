import { describe, expect, it } from 'vitest';
import { AuthBusyError, hashPassword, verifyPassword } from '../../../src/modules/accounts/services/password.service.js';

describe('password hashing', () => {
  it('uses unique salts and verifies only correct passwords', async () => {
    const first = await hashPassword('correct');
    const second = await hashPassword('correct');
    expect(first).not.toBe(second);
    expect(await verifyPassword('correct', first)).toBe(true);
    expect(await verifyPassword('wrong', first)).toBe(false);
    expect(await verifyPassword('correct', null)).toBe(false);
    expect(await verifyPassword('correct', 'invalid')).toBe(false);
  }, 15000);
  it('rejects work beyond capacity', async () => {
    const first = hashPassword('a');
    const second = hashPassword('b');
    await expect(hashPassword('c')).rejects.toBeInstanceOf(AuthBusyError);
    await Promise.all([first, second]);
  }, 15000);
});
