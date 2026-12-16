import type { z } from 'zod';

export interface Issue {
  path: string;
  message: string;
}

export function zodIssues(err: z.ZodError): Issue[] {
  const out: Issue[] = [];
  for (const i of err.issues) {
    if (i.code === 'unrecognized_keys') {
      // zod reports unknown keys at the object root; name each offending key instead.
      for (const key of i.keys) out.push({ path: key, message: 'unknown field' });
      continue;
    }
    out.push({ path: i.path.join('.') || '(root)', message: i.message });
  }
  return out;
}


/** Error body shape shared by every HTTP error (docs/API.md "Errors"). */
export interface ErrorBody {
  error: string;
  message: string;
  [extra: string]: unknown;
}

export function errorBody(code: string, message: string, extra: Record<string, unknown> = {}): ErrorBody {
  return { error: code, message, ...extra };
}

/** Validation 400 body per docs/API.md: `fields` maps each offending setting/param to its message. */
export function validationError(issues: Issue[]) {
  const fields: Record<string, string> = {};
  for (const i of issues) {
    if (!(i.path in fields)) fields[i.path] = i.message;
  }
  const message = issues.map((i) => (i.path === '(root)' ? i.message : `${i.path}: ${i.message}`)).join('; ');
  return errorBody('validation_error', message || 'invalid request', { fields });
}

export function dbUnavailable(what: string) {
  return errorBody('db_unavailable', `${what} unavailable: database not reachable`);
}
