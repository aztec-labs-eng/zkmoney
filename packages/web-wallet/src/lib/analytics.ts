export type AnalyticsEvent = PXE_BOOT_EVENT | ONBOARDING_EVENT | ACTION_EVENT

export type PXE_BOOT_EVENT = "pxe_boot_completed" | "pxe_boot_failed"

export type ONBOARDING_EVENT =
  | "onboarding_started"
  | "onboarding_signin_completed"
  | "onboarding_account_created"
  | "onboarding_tag_claimed"
  | "onboarding_oxide_stage"
  | "onboarding_email_step"
  | "onboarding_completed"

/** Screen-action failures, reported by useAsyncAction for any named action. */
export type ACTION_EVENT = "action_failed"

export type AnalyticsProps = Record<string, string | number | boolean | undefined>

/** Absent URL (dev/e2e) disables analytics entirely: fireEvent no-ops. */
export const analyticsUrl = import.meta.env.VITE_ZKMONEY_API_URL as string | undefined

/** Build identity, so a funnel regression can be pinned to a deploy. "dev" for un-baked builds. */
const appVersion = (import.meta.env.VITE_APP_VERSION as string | undefined) ?? "dev"

/**
 * Opt-in consent gate. Fails closed: until App.tsx binds the config-backed getter AND the user has
 * granted consent (local config `analyticsConsent`), no event leaves the device.
 */
let consentGranted: () => boolean = () => false

export function bindAnalyticsConsent(getter: () => boolean) {
  consentGranted = getter
}

export function analyticsEnabled(): boolean {
  return !!analyticsUrl && consentGranted()
}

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
  if (!analyticsEnabled()) return
  try {
    void fetch(`${analyticsUrl}/events`, {
      method: "POST",
      keepalive: true,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        event,
        session_id: sessionId(),
        platform: "web",
        app_version: appVersion,
        props,
      }),
    }).catch(() => {})
  } catch {
    // Analytics must never break the app.
  }
}

/** ms since the last call, or since creation: one call reads elapsed time, repeated calls lap a pipeline. */
export function lapTimer(): () => number {
  let last = performance.now()
  return () => {
    const now = performance.now()
    const ms = Math.round(now - last)
    last = now
    return ms
  }
}

/** Error text for events: strip emails and @tags (some messages interpolate the handle), cap length. */
export function scrub(message: string): string {
  return message
    .replace(/\S+@\S+\.\S+/g, "<email>")
    .replace(/@[A-Za-z0-9_]+/g, "@<tag>")
    .slice(0, 200)
}
