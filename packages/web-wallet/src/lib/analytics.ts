import posthog from "posthog-js"
import type { PostHogConfig } from "posthog-js"

export type AnalyticsEvent =
  | "pxe_boot_completed"
  | "pxe_boot_failed"
  | "onboarding_started"
  | "onboarding_signin_completed"
  | "onboarding_account_created"
  | "onboarding_tag_claimed"
  | "onboarding_oxide_stage"
  | "onboarding_email_step"
  | "onboarding_fpc_stage"
  | "onboarding_completed"
  | "onboarding_failed"
  | "enter_completed"

export type AnalyticsProps = Record<string, string | number | boolean | undefined>

/** Absent token (dev/e2e) disables analytics entirely: the provider is not mounted, track no-ops. */
export const analyticsToken = import.meta.env.VITE_POSTHOG_PROJECT_TOKEN as string | undefined

/**
 * PostHogProvider options (main.tsx). On top of the SDK defaults, the no-PII
 * overrides: URLs and the DOM carry the user's @tag, so nothing is auto-captured
 * — explicit allowlisted events only, and we never call identify().
 */
export const analyticsOptions: Partial<PostHogConfig> = {
  api_host: import.meta.env.VITE_POSTHOG_HOST,
  defaults: "2026-05-30",
  autocapture: false,
  capture_pageview: false,
  disable_session_recording: true,
  // Anonymous device id only.
  person_profiles: "identified_only",
}

/** For non-React code paths; components under the provider may use usePostHog() instead. */
export function track(event: AnalyticsEvent, props?: AnalyticsProps) {
  if (analyticsToken) posthog.capture(event, props)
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
