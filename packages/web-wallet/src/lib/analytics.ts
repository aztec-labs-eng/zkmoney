/** Every event the web wallet emits, grouped by funnel. */
export type AnalyticsEvent =
  // ── PXE boot ──
  | "pxe_boot_completed"
  | "pxe_boot_failed"
  // Per-tx phase timings (sync/sim/enclave/witgen/proving), from the sdk benchmark registry.
  | "tx_timing"
  // ── Onboarding funnel ──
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
  // Screen-action failures, reported by useAsyncAction for any named action.
  | "action_failed"
  // A Predicate verdict blocked a flow (`flow` prop only — never the address).
  | "screening_blocked"
  // Contact-send funnel (ULT-497): one event per settled transfer, confirm-to-mine duration plus
  // the amount range. The per-phase breakdown (sim/enclave/witgen/proving) rides tx_timing.
  | "send_submitted"
  // ── Withdraw funnel (ULT-503) ── The screen emits the first three; the last two ride the
  // persisted record's own timestamps via the phase reporter in `withdrawFunnel.ts`, so an L1
  // wait that outlives the tab still reports on the next mount. `l1_wait_ms` is the headline.
  | "withdraw_opened"
  | "withdraw_confirmed"
  | "withdraw_submitted"
  | "withdraw_finalization_ready"
  | "withdraw_finalized"
  // ── SIPA deposit funnel (ULT-502) ── The resolve pair times the address derivation; the
  // publish pair times the ZK resolution proof + sponsored broadcast behind it (the headline
  // number). Stage laps ride deposit_resolve_stage. No event ever carries the address.
  | "deposit_sheet_opened"
  | "address_resolve_started"
  | "deposit_resolve_stage"
  | "address_resolve_succeeded"
  | "address_resolve_failed"
  | "address_published"
  | "address_publish_failed"
  | "deposit_funded"
  | "deposit_swept"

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

/**
 * Consent disclosure, shared by the onboarding modal and the Settings caption so the two can't
 * drift. Paylink events carry amount ranges and a hashed link identifier (derived from the link's
 * tagging public key), so neither may promise that amounts are never sent — "anonymized link
 * identifier" is the honest phrasing.
 */
export const ANALYTICS_CONSENT_COPY =
  "Share anonymous usage events — onboarding progress, timings, and payment-link activity as amount ranges (like “under $50”) tied to an anonymized link identifier. Never exact amounts, addresses, or tags. You can change this any time in Settings."

export const ANALYTICS_SETTINGS_COPY =
  "Anonymous events only — onboarding progress, timings, and payment-link activity as amount ranges tied to an anonymized link identifier. Never exact amounts, addresses, or tags."

/** Anonymous per-tab session id — survives a reload mid-onboarding, dies with the tab. */
export function sessionId(): string {
  let id = sessionStorage.getItem("zkm_sid")
  if (!id) {
    id = crypto.randomUUID()
    sessionStorage.setItem("zkm_sid", id)
  }
  return id
}

/** Fire-and-forget POST; keepalive survives page unload. Analytics must never break the app. */
function postJson(path: string, body: Record<string, unknown>): void {
  try {
    void fetch(`${analyticsUrl}${path}`, {
      method: "POST",
      keepalive: true,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => {})
  } catch {
    // Never let analytics break the app.
  }
}

/**
 * Fire-and-forget POST to the self-hosted zkmoney-api events table.
 * Explicit allowlisted events only — no autocapture, no identify.
 */
export function fireEvent(event: AnalyticsEvent, props?: AnalyticsProps) {
  if (!analyticsEnabled()) return
  postJson("/events", {
    event,
    session_id: sessionId(),
    platform: "web",
    app_version: appVersion,
    props,
  })
}

/** Ascending ladder; anything at or above the last threshold clamps to ">=1k". */
const AMOUNT_BUCKETS: [bigint, string][] = [
  [5n, "<5"],
  [10n, "<10"],
  [50n, "<50"],
  [100n, "<100"],
  [500n, "<500"],
  [1000n, "<1k"],
]

/** Compares in atomic units — an exact amount never becomes a float and never leaves the device. */
export function amountBucket(amount: bigint, decimals: number): string {
  const scale = 10n ** BigInt(decimals)
  for (const [threshold, label] of AMOUNT_BUCKETS) if (amount < threshold * scale) return label
  return ">=1k"
}

const PAYLINK_PH_DOMAIN = "zkm/paylink-analytics/v2\0"

export type PaylinkFlavor = "direct" | "email" | "zk"

// Wire-fixed: append new flavors, never renumber — a changed byte splits every existing funnel.
const PAYLINK_FLAVOR_BYTE: Record<PaylinkFlavor, number> = { direct: 0, email: 1, zk: 2 }

const ROLLUP_ADDRESS_BYTES = 20
const TAGGING_PUBLIC_KEY_BYTES = 64

/**
 * Funnel join key, client stage. Creator and claimant both hold the link's tagging public key (it
 * rides the bearer fragment and never appears on-chain), so both derive the same value — and only
 * link holders can. Flavor is an input because deterministic paylink key derivation is
 * flavor-blind (a direct and an email link can share a tagging key); the rollup address because
 * the same key material recurs across networks. This stage keeps the raw key off the wire; the
 * server's pepper breaks the stored pid back to this hash.
 */
export async function paylinkPh(input: {
  /** Active network's rollup address, `0x` + 40 hex. */
  rollupAddress: string
  flavor: PaylinkFlavor
  /** The paylink inline codec's 64-byte (x ‖ y) point encoding. */
  taggingPublicKey: { toBuffer(): Uint8Array }
}): Promise<string> {
  const addr = input.rollupAddress.toLowerCase()
  if (!/^0x[0-9a-f]{40}$/.test(addr)) throw new Error("malformed rollup address")
  const keyBytes = input.taggingPublicKey.toBuffer()
  if (keyBytes.length !== TAGGING_PUBLIC_KEY_BYTES) {
    throw new Error("tagging public key must be the 64-byte inline-codec point")
  }
  const prefix = new TextEncoder().encode(PAYLINK_PH_DOMAIN)
  const bytes = new Uint8Array(prefix.length + ROLLUP_ADDRESS_BYTES + 1 + TAGGING_PUBLIC_KEY_BYTES)
  bytes.set(prefix)
  for (let i = 0; i < ROLLUP_ADDRESS_BYTES; i++) {
    bytes[prefix.length + i] = parseInt(addr.slice(2 + 2 * i, 4 + 2 * i), 16)
  }
  bytes[prefix.length + ROLLUP_ADDRESS_BYTES] = PAYLINK_FLAVOR_BYTE[input.flavor]
  bytes.set(keyBytes, prefix.length + ROLLUP_ADDRESS_BYTES + 1)
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")
}

export interface PaylinkEvent {
  stage: "created" | "claimed"
  flavor: PaylinkFlavor
  amount_bucket: string
  paylink_ph: string
}

/**
 * Paylink events take their own route: fireEvent posts to /events, whose lenient table has no
 * peppered pid column, so a paylink hash landing there would be chain-joinable. No session id —
 * the pid is the only join, deliberately.
 */
export function firePaylinkEvent(event: PaylinkEvent) {
  if (!analyticsEnabled()) return
  postJson("/paylink-events", { ...event, app_version: appVersion })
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
  | "user_not_registered"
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
  [/UserNotFound|User not found/, "user_not_registered"],
  [/no account for this session/, "wallet_locked"],
]

export function failureCode(error: unknown): FailureCode {
  const message = error instanceof Error ? error.message : String(error)
  for (const [pattern, code] of FAILURE_PATTERNS) if (pattern.test(message)) return code
  return "unknown"
}
