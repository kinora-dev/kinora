import type { z } from 'zod'

/** First issue per top-level field, keyed by field name. */
export function fieldErrors(error: z.ZodError): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const issue of error.issues)
    errors[String(issue.path[0])] ??= issue.message
  return errors
}
