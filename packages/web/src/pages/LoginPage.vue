<script setup lang="ts">
import { Badge } from '@kinora/ui/badge'
import { Button } from '@kinora/ui/button'
import { Field, FieldError, FieldLabel } from '@kinora/ui/field'
import { Input } from '@kinora/ui/input'
import { reactive, ref } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { z } from 'zod'
import AuthLayout from '@/components/auth/AuthLayout.vue'
import SocialButtons from '@/components/auth/SocialButtons.vue'
import { authClient } from '@/lib/auth'
import { fieldErrors } from '@/lib/form'
import { session } from '@/lib/session'

const router = useRouter()
const route = useRoute()
const serverError = ref('')
const lastMethod = authClient.getLastUsedLoginMethod()

// Honor ?redirect= (e.g. an invite link); internal paths only.
function destination(): string | { name: string } {
  const r = route.query.redirect
  return typeof r === 'string' && r.startsWith('/') ? r : { name: 'overview' }
}

const schema = z.object({
  email: z.string().min(1, 'Email is required').pipe(z.email('Enter a valid email')),
  password: z.string().min(1, 'Password is required'),
})
const form = reactive({ email: '', password: '' })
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
    const { data, error } = await authClient.signIn.email(result.data)
    if (error || !data) {
      serverError.value = error?.message ?? 'Sign in failed'
      return
    }
    // Hydrate the full session user (hasPassword, mailerEnabled) before the redirect.
    await session.refresh()
    if (!session.user.value) {
      serverError.value = 'Sign in failed'
      return
    }
    router.push(destination())
  }
  finally {
    submitting.value = false
  }
}

const labelClass = 'font-mono text-[11px] tracking-wider text-muted-foreground uppercase group-data-[invalid=true]/field:text-destructive'
</script>

<template>
  <AuthLayout tag="Sign in to continue">
    <SocialButtons />

    <form class="space-y-4" novalidate @submit.prevent="onSubmit">
      <Field class="gap-2" :data-invalid="!!errors.email || undefined">
        <FieldLabel for="login-email" :class="labelClass">
          Email
        </FieldLabel>
        <Input
          id="login-email" v-model="form.email" type="email" autocomplete="email" placeholder="you@team.dev"
          :aria-invalid="!!errors.email" :aria-describedby="errors.email ? 'login-email-error' : undefined"
        />
        <FieldError v-if="errors.email" id="login-email-error">
          {{ errors.email }}
        </FieldError>
      </Field>

      <Field class="gap-2" :data-invalid="!!errors.password || undefined">
        <div class="flex items-center justify-between">
          <FieldLabel for="login-password" :class="labelClass">
            Password
          </FieldLabel>
          <RouterLink :to="{ name: 'forgot-password' }" class="font-mono text-[11px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
            Forgot password?
          </RouterLink>
        </div>
        <Input
          id="login-password" v-model="form.password" type="password" autocomplete="current-password" placeholder="••••••••"
          :aria-invalid="!!errors.password" :aria-describedby="errors.password ? 'login-password-error' : undefined"
        />
        <FieldError v-if="errors.password" id="login-password-error">
          {{ errors.password }}
        </FieldError>
      </Field>

      <p v-if="serverError" class="rounded-md border border-fail/30 bg-fail/10 px-3 py-2 text-xs text-fail">
        {{ serverError }}
      </p>

      <div class="relative">
        <Button type="submit" :disabled="submitting" class="w-full bg-signal text-white hover:bg-signal/90 focus-visible:ring-signal/40">
          {{ submitting ? 'Signing in…' : 'Sign in' }}
        </Button>
        <Badge v-if="lastMethod === 'email'" class="absolute -top-2 -right-2 border-signal/30 bg-background px-1.5 py-0.5 text-[9px] leading-none tracking-wider text-signal shadow-sm">
          Last used
        </Badge>
      </div>
    </form>

    <template #footer>
      No account?
      <RouterLink :to="{ name: 'signup' }" class="font-medium text-foreground underline-offset-4 hover:underline">
        Create one
      </RouterLink>
    </template>
  </AuthLayout>
</template>
