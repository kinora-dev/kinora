import { computed, defineComponent, h, ref } from 'vue'
import { Field, FieldDescription, FieldError, FieldLabel } from '.'
import { Button } from '../button'
import { Input } from '../input'

// A one-field form validated on submit, the way the apps do it. It records the value it accepted, for the test.
export const Email = defineComponent(() => {
  const email = ref('')
  const error = ref('')
  const submitted = ref('none')
  // The error joins the description, so a screen reader announces both.
  const describedBy = computed(() => error.value ? 'email-description email-error' : 'email-description')

  function onSubmit(event: Event): void {
    event.preventDefault()
    error.value = /^\S[^\s@]*@\S[^\s.]*\.\S+$/.test(email.value) ? '' : 'Enter a valid email'
    if (!error.value)
      submitted.value = email.value
  }

  return () => [
    h('form', { novalidate: true, onSubmit }, [
      h(Field, { 'data-invalid': error.value ? true : undefined }, () => [
        h(FieldLabel, { for: 'email' }, () => 'Email'),
        h(Input, {
          'id': 'email',
          'type': 'email',
          'placeholder': 'you@team.dev',
          'modelValue': email.value,
          'onUpdate:modelValue': (v: string | number) => (email.value = String(v)),
          'aria-invalid': !!error.value,
          'aria-describedby': describedBy.value,
        }),
        h(FieldDescription, { id: 'email-description' }, () => 'We only use it to sign you in.'),
        error.value ? h(FieldError, { id: 'email-error' }, () => error.value) : null,
      ]),
      h(Button, { type: 'submit' }, () => 'Send reset link'),
    ]),
    h('output', { 'data-testid': 'submitted' }, submitted.value),
  ]
})
