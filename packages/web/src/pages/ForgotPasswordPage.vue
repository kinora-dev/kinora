<script setup lang="ts">
import { Button } from '@kinora/ui/button'
import { Field, FieldError, FieldLabel } from '@kinora/ui/field'
import { Input } from '@kinora/ui/input'
import { reactive, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { z } from 'zod'
import AuthLayout from '@/components/auth/AuthLayout.vue'
import { authClient } from '@/lib/auth'
import { fieldErrors } from '@/lib/form'

const serverError = ref('')
const sent = ref(false)

const schema = z.object({
  email: z.string().min(1, 'Email is required').pipe(z.email('Enter a valid email')),
})
const form = reactive({ email: '' })
const errors = ref<Record<string, string>>({})
const submitting = ref(false)

async function onSubmit(): Promise<void> {
  const result = schema.safeParse(form)
  errors.value = result.success ? {} : fieldErrors(result.error)
  serverError.value = ''
  if (!result.success)
    return
  submitting.value = true
  const { error } = await authClient.requestPasswordReset({
    email: result.data.email,
    redirectTo: `${window.location.origin}/reset-password`,
  })
  submitting.value = false
  if (error) {
    serverError.value = error.message ?? 'Could not send the reset email'
    return
  }
  // Same response whether the account exists or not: no account enumeration.
  sent.value = true
}

const labelClass = 'font-mono text-[11px] tracking-wider text-muted-foreground uppercase group-data-[invalid=true]/field:text-destructive'
</script>

<template>
  <AuthLayout tag="Reset your password">
    <div v-if="sent" class="flex flex-col gap-4">
      <p class="text-sm leading-relaxed text-muted-foreground">
        If an account exists for that address, a reset link is on its way.
        Check your inbox (and spam folder).
      </p>
      <RouterLink to="/login" class="font-mono text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
        Back to sign in
      </RouterLink>
    </div>

    <form v-else class="flex flex-col gap-4" novalidate @submit.prevent="onSubmit">
      <Field class="gap-2" :data-invalid="!!errors.email || undefined">
        <FieldLabel for="forgot-email" :class="labelClass">
          Email
        </FieldLabel>
        <Input
          id="forgot-email" v-model="form.email" type="email" autocomplete="email" placeholder="you@team.dev"
          :aria-invalid="!!errors.email" :aria-describedby="errors.email ? 'forgot-email-error' : undefined"
        />
        <FieldError v-if="errors.email" id="forgot-email-error">
          {{ errors.email }}
        </FieldError>
      </Field>

      <p v-if="serverError" class="font-mono text-xs text-fail">
        {{ serverError }}
      </p>

      <Button type="submit" :disabled="submitting" class="font-mono text-xs">
        {{ submitting ? 'Sending…' : 'Send reset link' }}
      </Button>

      <p class="text-center text-sm text-muted-foreground">
        Remembered it?
        <RouterLink to="/login" class="text-foreground underline-offset-4 hover:underline">
          Sign in
        </RouterLink>
      </p>
    </form>
  </AuthLayout>
</template>
