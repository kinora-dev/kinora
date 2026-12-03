<script setup lang="ts">
import { Button } from '@kinora/ui/button'
import { Field, FieldError, FieldLabel } from '@kinora/ui/field'
import { Input } from '@kinora/ui/input'
import { computed, reactive, ref } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import { z } from 'zod'
import AuthLayout from '@/components/auth/AuthLayout.vue'
import { authClient } from '@/lib/auth'
import { fieldErrors } from '@/lib/form'

const route = useRoute()
const router = useRouter()
const serverError = ref('')

// better-auth redirects here with ?token=, or ?error= when the link is invalid/expired.
const token = computed(() => (typeof route.query.token === 'string' ? route.query.token : ''))
const linkError = computed(() => typeof route.query.error === 'string')

const schema = z.object({
  password: z.string().min(8, 'At least 8 characters'),
  confirm: z.string(),
}).refine(v => v.password === v.confirm, { message: 'Passwords do not match', path: ['confirm'] })
const form = reactive({ password: '', confirm: '' })
const errors = ref<Record<string, string>>({})
const submitting = ref(false)

async function onSubmit(): Promise<void> {
  const result = schema.safeParse(form)
  errors.value = result.success ? {} : fieldErrors(result.error)
  serverError.value = ''
  if (!result.success)
    return
  submitting.value = true
  const { error } = await authClient.resetPassword({ newPassword: result.data.password, token: token.value })
  submitting.value = false
  if (error) {
    serverError.value = error.message ?? 'Could not reset the password'
    return
  }
  toast.success('Password updated. Sign in with your new password.')
  await router.push({ name: 'login' })
}

const labelClass = 'font-mono text-[11px] tracking-wider text-muted-foreground uppercase group-data-[invalid=true]/field:text-destructive'
</script>

<template>
  <AuthLayout tag="Choose a new password">
    <div v-if="linkError || !token" class="flex flex-col gap-4">
      <p class="text-sm leading-relaxed text-muted-foreground">
        This reset link is invalid or has expired. Request a new one.
      </p>
      <RouterLink to="/forgot-password" class="font-mono text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
        Request a new link
      </RouterLink>
    </div>

    <form v-else class="flex flex-col gap-4" novalidate @submit.prevent="onSubmit">
      <Field class="gap-2" :data-invalid="!!errors.password || undefined">
        <FieldLabel for="reset-password" :class="labelClass">
          New password
        </FieldLabel>
        <Input
          id="reset-password" v-model="form.password" type="password" autocomplete="new-password" placeholder="••••••••"
          :aria-invalid="!!errors.password" :aria-describedby="errors.password ? 'reset-password-error' : undefined"
        />
        <FieldError v-if="errors.password" id="reset-password-error">
          {{ errors.password }}
        </FieldError>
      </Field>

      <Field class="gap-2" :data-invalid="!!errors.confirm || undefined">
        <FieldLabel for="reset-confirm" :class="labelClass">
          Confirm password
        </FieldLabel>
        <Input
          id="reset-confirm" v-model="form.confirm" type="password" autocomplete="new-password" placeholder="••••••••"
          :aria-invalid="!!errors.confirm" :aria-describedby="errors.confirm ? 'reset-confirm-error' : undefined"
        />
        <FieldError v-if="errors.confirm" id="reset-confirm-error">
          {{ errors.confirm }}
        </FieldError>
      </Field>

      <p v-if="serverError" class="font-mono text-xs text-fail">
        {{ serverError }}
      </p>

      <Button type="submit" :disabled="submitting" class="font-mono text-xs">
        {{ submitting ? 'Updating…' : 'Update password' }}
      </Button>
    </form>
  </AuthLayout>
</template>
