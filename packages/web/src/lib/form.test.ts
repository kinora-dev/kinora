import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { fieldErrors } from './form'

describe('fieldErrors', () => {
  const schema = z.object({
    email: z.email('Enter a valid email'),
    password: z.string().min(8, 'At least 8 characters').regex(/\d/, 'Add a digit'),
    confirm: z.string(),
  }).refine(v => v.password === v.confirm, { message: 'Passwords do not match', path: ['confirm'] })

  it('keeps the first message of each field, refinements included', () => {
    const result = schema.safeParse({ email: 'nope', password: 'short', confirm: 'other' })
    expect(result.success).toBe(false)
    expect(fieldErrors(result.error!)).toEqual({
      email: 'Enter a valid email',
      password: 'At least 8 characters',
      confirm: 'Passwords do not match',
    })
  })

  it('reports a refinement alone when the fields themselves are valid', () => {
    const result = schema.safeParse({ email: 'a@b.dev', password: 'longenough1', confirm: 'other' })
    expect(fieldErrors(result.error!)).toEqual({ confirm: 'Passwords do not match' })
  })
})
