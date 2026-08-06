export type AnalyticsEvent = PXE_BOOT_EVENT | ONBOARDING_EVENT | ACTION_EVENT

export type PXE_BOOT_EVENT = "pxe_boot_completed" | "pxe_boot_failed"

export type ONBOARDING_EVENT =
  | "onboarding_started"
  | "onboarding_signin_completed"
  | "onboarding_account_created"
  // `tag_claimed` means CONFIRMED on the Registry; `tag_custody` means the bundler holds the op
  // (optimistic path). The confirmed event for a submitted op fires from the detection tick with
  // custody_to_confirmed_ms from the durable record, so the pair never needs cross-session pairing.
  | "onboarding_tag_claimed"
  | "onboarding_tag_custody"
  | "onboarding_oxide_stage"
  | "onboarding_email_step"
  | "onboarding_completed"

/** Screen-action failures, reported by useAsyncAction for any named action. */
export type ACTION_EVENT = "action_failed"

export type AnalyticsProps = Record<string, string | number | boolean | undefined>

/** Absent URL (dev/e2e) disables analytics entirely: fireEvent no-ops. */
export const analyticsUrl = import.meta.env.VITE_ZKMONEY_API_URL as string | undefined

/** Build identity, so a funnel regression can be pinned to a deploy. "dev" for un-baked builds. */
export const appVersion = (import.meta.env.VITE_APP_VERSION as string | undefined) ?? "dev"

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
export function sessionId(): string {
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

/**
 * Closed set of failure labels. Error text never reaches the backend: onboarding messages
 * interpolate wire names and account addresses (`Registry resolves <tag>.zk.money to 0x…`), and
 * publishing those would link a plaintext tag to its account — the pairing the on-chain design
 * avoids by storing only the tag hash. Matching reads the message; only the label is ever emitted,
 * so a message that matches nothing degrades to "unknown" rather than leaking.
 */
export type FailureCode =
  | "tag_taken"
  | "tag_mismatch"
  | "signin_cancelled"
  | "signin_timeout"
  | "popup_blocked"
  | "handle_missing"
  | "wallet_locked"
  | "wallet_not_ready"
  | "passkey_no_key_material"
  | "state_lost"
  | "userop_timeout"
  | "userop_reverted"
  | "registry_mismatch"
  | "key_not_installed"
  | "contract_missing"
  | "unknown"

const FAILURE_PATTERNS: [RegExp, FailureCode][] = [
  [/is already taken/, "tag_taken"],
  [/is not the tag this passkey claimed/, "tag_mismatch"],
  [/sign-in was cancelled/, "signin_cancelled"],
  [/sign-in timed out/, "signin_timeout"],
  [/popup was blocked/, "popup_blocked"],
  [/choose your @tag/, "handle_missing"],
  [/wallet is locked/, "wallet_locked"],
  [/wallet not ready/, "wallet_not_ready"],
  [/returned no key material/, "passkey_no_key_material"],
  [/state lost|without claim artifacts/, "state_lost"],
  [/not included within/, "userop_timeout"],
  [/reverted on-chain/, "userop_reverted"],
  [/Registry resolves/, "registry_mismatch"],
  [/no r1 key was installed/, "key_not_installed"],
  [/not found on-chain|not registered in PXE/, "contract_missing"],
]

export function failureCode(error: unknown): FailureCode {
  const message = error instanceof Error ? error.message : String(error)
  for (const [pattern, code] of FAILURE_PATTERNS) if (pattern.test(message)) return code
  return "unknown"
}
