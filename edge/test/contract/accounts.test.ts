import { describe, expect, it } from 'vitest';
import { createUserSchema, loginSchema, updateUserSchema } from '../../src/contracts/accounts.js';

describe('account request contract', () => {
  it('normalizes usernames and rejects fields outside the login contract', () => {
    expect(loginSchema.parse({ username: '  Admin  ', password: 'valid-password' }))
      .toEqual({ username: 'admin', password: 'valid-password' });
    expect(loginSchema.safeParse({ username: 'admin', password: 'valid-password', role: 'admin' }).success).toBe(false);
  });

  it('enforces roles, password length and nonempty user updates', () => {
    expect(createUserSchema.safeParse({ username: 'user', role: 'owner', password: 'valid-password' }).success).toBe(false);
    expect(loginSchema.safeParse({ username: 'user', password: '1234' }).success).toBe(false);
    expect(updateUserSchema.safeParse({}).success).toBe(false);
    expect(updateUserSchema.safeParse({ disabled: false }).success).toBe(true);
  });
});
