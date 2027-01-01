import * as Sentry from '@sentry/vue'
import { createApp } from 'vue'
import App from './App.vue'
import { initAnalytics } from './lib/analytics'
import { env } from './lib/env'
import { envelopeUrl } from './lib/sentry'
import { isChunkLoadError, watchForUpdates } from './lib/updates'
import { router } from './router'
import './style.css'

initAnalytics()

const app = createApp(App)

if (import.meta.env.PROD && import.meta.env.VITE_KINORA_CLOUD === 'true' && env.sentryDsn) {
  Sentry.init({
    app,
    dsn: env.sentryDsn,
    tunnel: envelopeUrl(env.sentryDsn),
    environment: 'production',
    release: __KINORA_RELEASE__,
    integrations: [Sentry.browserTracingIntegration({ router })],
    tracesSampleRate: 0.1,
    // A chunk gone after a deploy is handled by watchForUpdates (full load of the target page).
    beforeSend: (event, hint) => isChunkLoadError(hint.originalException) ? null : event,
    // sendDefaultPii was removed in Sentry v11; dataCollection now defaults to collecting everything, so opt back into the v10 restrictive posture explicitly.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      genAI: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    },
  })
}

if (import.meta.env.PROD)
  watchForUpdates(router, __KINORA_BUILD__)

app.use(router).mount('#app')
