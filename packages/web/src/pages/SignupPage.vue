<script setup lang="ts">
import { Button } from '@kinora/ui/button'
import { Field, FieldError, FieldLabel } from '@kinora/ui/field'
import { Input } from '@kinora/ui/input'
import { reactive, ref } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { z } from 'zod'
import AuthLayout from '@/components/auth/AuthLayout.vue'
import SocialButtons from '@/components/auth/SocialButtons.vue'
import { track } from '@/lib/analytics'
import { authClient } from '@/lib/auth'
import { fieldErrors } from '@/lib/form'
import { session } from '@/lib/session'

const router = useRouter()
const route = useRoute()
const serverError = ref('')

// Honor ?redirect= (e.g. an invite link); internal paths only.
function destination(): string | { name: string } {
  const r = route.query.redirect
  return typeof r === 'string' && r.startsWith('/') ? r : { name: 'overview' }
}

const schema = z.object({
  email: z.string().min(1, 'Email is required').pipe(z.email('Enter a valid email')),
  password: z.string().min(8, 'At least 8 characters'),
  confirmPassword: z.string().min(1, 'Confirm your password'),
}).refine(d => d.password === d.confirmPassword, {
  message: 'Passwords do not match',
  path: ['confirmPassword'],
})
const form = reactive({ email: '', password: '', confirmPassword: '' })
const errors = ref<Record<string, string>>({})
const submitting = ref(false)

async function onSubmit(): Promise<void> {
  const result = schema.safeParse(form)
  errors.value = result.success ? {} : fieldErrors(result.error)
  serverError.value = ''
  if (!result.success)
    return
  submitting.value = true
  try {
    const { email, password } = result.data
    const { data, error } = await authClient.signUp.email({ name: email, email, password, callbackURL: window.location.origin })
    if (error || !data) {
      serverError.value = error?.message ?? 'Sign up failed'
      return
    }
    // Hydrate the full session user (hasPassword, mailerEnabled) before the redirect.
    await session.refresh()
    if (!session.user.value) {
      serverError.value = 'Sign up failed'
      return
    }
    track('signup', { method: 'email' })
    router.push(destination())
  }
  finally {
    submitting.value = false
  }
}

const labelClass = 'font-mono text-[11px] tracking-wider text-muted-foreground uppercase group-data-[invalid=true]/field:text-destructive'
</script>

<template>
  <AuthLayout tag="Create your workspace">
    <SocialButtons />

    <form class="space-y-4" novalidate @submit.prevent="onSubmit">
      <Field class="gap-2" :data-invalid="!!errors.email || undefined">
        <FieldLabel for="signup-email" :class="labelClass">
          Email
        </FieldLabel>
        <Input
          id="signup-email" v-model="form.email" type="email" autocomplete="email" placeholder="you@team.dev"
          :aria-invalid="!!errors.email" :aria-describedby="errors.email ? 'signup-email-error' : undefined"
        />
        <FieldError v-if="errors.email" id="signup-email-error">
          {{ errors.email }}
        </FieldError>
      </Field>

      <Field class="gap-2" :data-invalid="!!errors.password || undefined">
        <FieldLabel for="signup-password" :class="labelClass">
          Password
        </FieldLabel>
        <Input
          id="signup-password" v-model="form.password" type="password" autocomplete="new-password" placeholder="at least 8 characters"
          :aria-invalid="!!errors.password" :aria-describedby="errors.password ? 'signup-password-error' : undefined"
        />
        <FieldError v-if="errors.password" id="signup-password-error">
          {{ errors.password }}
        </FieldError>
      </Field>

      <Field class="gap-2" :data-invalid="!!errors.confirmPassword || undefined">
        <FieldLabel for="signup-confirm" :class="labelClass">
          Confirm password
        </FieldLabel>
        <Input
          id="signup-confirm" v-model="form.confirmPassword" type="password" autocomplete="new-password" placeholder="••••••••"
          :aria-invalid="!!errors.confirmPassword" :aria-describedby="errors.confirmPassword ? 'signup-confirm-error' : undefined"
        />
        <FieldError v-if="errors.confirmPassword" id="signup-confirm-error">
          {{ errors.confirmPassword }}
        </FieldError>
      </Field>

      <p v-if="serverError" class="rounded-md border border-fail/30 bg-fail/10 px-3 py-2 text-xs text-fail">
        {{ serverError }}
      </p>

      <Button type="submit" :disabled="submitting" class="w-full bg-signal text-white hover:bg-signal/90 focus-visible:ring-signal/40">
        {{ submitting ? 'Creating…' : 'Create account' }}
      </Button>
    </form>

    <template #footer>
      Already have an account?
      <RouterLink :to="{ name: 'login' }" class="font-medium text-foreground underline-offset-4 hover:underline">
        Sign in
      </RouterLink>
    </template>
  </AuthLayout>
</template>
