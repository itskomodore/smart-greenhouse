import { z } from 'zod';

export const roleSchema = z.enum(['viewer', 'operator', 'admin']);
export const usernameSchema = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9_.-]{2,31}$/);
export const passwordSchema = z.string().min(5).max(128);

export const loginSchema = z.object({ username: usernameSchema, password: passwordSchema }).strict();
export const changePasswordSchema = z.object({ current_password: passwordSchema, new_password: passwordSchema }).strict();
export const createUserSchema = z.object({ username: usernameSchema, role: roleSchema, password: passwordSchema }).strict();
export const updateUserSchema = z.object({ role: roleSchema.optional(), disabled: z.boolean().optional() }).strict()
  .refine((value) => value.role !== undefined || value.disabled !== undefined);
export const resetPasswordSchema = z.object({ password: passwordSchema }).strict();

export type Role = z.infer<typeof roleSchema>;
export type LoginRequest = z.input<typeof loginSchema>;
export type ChangePasswordRequest = z.input<typeof changePasswordSchema>;
export type CreateUserRequest = z.input<typeof createUserSchema>;
export type UpdateUserRequest = z.input<typeof updateUserSchema>;
export type ResetPasswordRequest = z.input<typeof resetPasswordSchema>;

export const userSchema = z.object({ id: z.string(), username: z.string(), role: roleSchema, disabled: z.boolean(), must_change_password: z.boolean() });
export const userResponseSchema = z.object({ user: userSchema });
export const usersResponseSchema = z.object({ users: z.array(userSchema) });
export const okResponseSchema = z.object({ ok: z.literal(true) });
export type User = z.infer<typeof userSchema>;
export type UserResponse = z.infer<typeof userResponseSchema>;
export type UsersResponse = z.infer<typeof usersResponseSchema>;
export type OkResponse = z.infer<typeof okResponseSchema>;
