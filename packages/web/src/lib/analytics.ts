// Loads only in cloud builds, self-host builds never send events.
const UMAMI_SRC = 'https://sonar.jorisgallot.dev/script.js'
const websiteId = import.meta.env.VITE_UMAMI_WEBSITE_ID

declare global {
  interface Window {
    umami?: { track: (event: string, data?: Record<string, unknown>) => void }
  }
}

// Events fired before the deferred script loads (e.g. right after an OAuth redirect).
let pending: [string, Record<string, unknown> | undefined][] | null = null

export function initAnalytics(): void {
  if (!import.meta.env.PROD || !websiteId)
    return
  pending = []
  const s = document.createElement('script')
  s.defer = true
  s.src = UMAMI_SRC
  s.dataset.websiteId = websiteId
  s.onload = () => {
    const queued = pending ?? []
    pending = null
    for (const [event, data] of queued)
      window.umami?.track(event, data)
  }
  s.onerror = () => (pending = null)
  document.head.appendChild(s)
}

export function track(event: string, data?: Record<string, unknown>): void {
  if (window.umami)
    window.umami.track(event, data)
  else
    pending?.push([event, data])
}
