export type AnalyticsEvent = PXE_BOOT_EVENT | ONBOARDING_EVENT

export type PXE_BOOT_EVENT = "pxe_boot_completed" | "pxe_boot_failed"

export type ONBOARDING_EVENT =
  | "onboarding_started"
  | "onboarding_signin_completed"
  | "onboarding_account_created"
  | "onboarding_tag_claimed"
  | "onboarding_oxide_stage"
  | "onboarding_email_step"
  | "onboarding_fpc_stage"
  | "onboarding_completed"
  | "onboarding_failed"

export type AnalyticsProps = Record<string, string | number | boolean | undefined>

/** Absent URL (dev/e2e) disables analytics entirely: track no-ops. */
export const analyticsUrl = import.meta.env.VITE_ZKMONEY_API_URL as string | undefined

/** Anonymous per-tab session id — survives a reload mid-onboarding, dies with the tab. */
function sessionId(): string {
  let id = sessionStorage.getItem("zkm_sid")
  if (!id) {
    id = crypto.randomUUID()
    sessionStorage.setItem("zkm_sid", id)
  }
  return id
}

/**
 * Fire-and-forget POST to the self-hosted zkmoney-api events table; keepalive survives page unload.
 * Explicit allowlisted events only — no autocapture, no identify.
 */
export function fireEvent(event: AnalyticsEvent, props?: AnalyticsProps) {
  if (!analyticsUrl) return
  try {
    void fetch(`${analyticsUrl}/events`, {
      method: "POST",
      keepalive: true,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event, session_id: sessionId(), platform: "web", props }),
    }).catch(() => {})
  } catch {
    // Analytics must never break the app.
  }
}

/** `const done = startTimer(); …; done()` → elapsed ms. */
export function startTimer(): () => number {
  const t0 = performance.now()
  return () => Math.round(performance.now() - t0)
}

/**
 * Per-stage stopwatch for sequential pipelines: each enter() closes the previous
 * stage and returns its duration; finish() closes the last and returns all
 * durations keyed `<stage>_ms`.
 */
export function stageTracker() {
  let prev: string | undefined
  let t0 = performance.now()
  const durations: Record<string, number> = {}
  const close = () => {
    const now = performance.now()
    if (prev) durations[`${prev}_ms`] = Math.round(now - t0)
    t0 = now
  }
  return {
    enter(stage: string): number {
      const sincePrev = Math.round(performance.now() - t0)
      close()
      prev = stage
      return sincePrev
    },
    finish(): Record<string, number> {
      close()
      prev = undefined
      return durations
    },
  }
}

/** Error text for events: strip emails and @tags (some messages interpolate the handle), cap length. */
export function scrub(message: string): string {
  return message
    .replace(/\S+@\S+\.\S+/g, "<email>")
    .replace(/@[A-Za-z0-9_]+/g, "@<tag>")
    .slice(0, 200)
}
