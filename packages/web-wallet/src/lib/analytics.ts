export type AnalyticsEvent =
  | PXE_BOOT_EVENT
  | ONBOARDING_EVENT
  | ACTION_EVENT
  | SEND_EVENT
  | DEPOSIT_EVENT
  | WITHDRAW_EVENT
  | TX_TIMING_EVENT

export type PXE_BOOT_EVENT = "pxe_boot_completed" | "pxe_boot_failed"

/** Per-tx phase timings (sync/sim/enclave/witgen/proving), from the sdk benchmark registry. */
export type TX_TIMING_EVENT = "tx_timing"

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

/**
 * Contact-send funnel (ULT-497): one event per settled transfer, confirm-to-mine duration plus the
 * amount range. The per-phase breakdown (sim/enclave/witgen/proving) rides tx_timing, flow "send".
 */
export type SEND_EVENT = "send_submitted"

/**
 * Withdraw funnel (ULT-503). The screen emits the first three; the last two ride the persisted
 * record's own timestamps via the phase reporter in `withdrawFunnel.ts`, so an L1 wait that
 * outlives the tab still reports on the next mount. `l1_wait_ms` (finalization-ready → finalized)
 * is the headline number.
 */
export type WITHDRAW_EVENT =
  | "withdraw_opened"
  | "withdraw_confirmed"
  | "withdraw_submitted"
  | "withdraw_finalization_ready"
  | "withdraw_finalized"

/**
 * SIPA deposit funnel (ULT-502). The resolve pair times the address derivation; the publish pair
 * times the ZK resolution proof + sponsored broadcast behind it (the headline number). Stage laps
 * ride deposit_resolve_stage like onboarding_oxide_stage. No event ever carries the address.
 */
export type DEPOSIT_EVENT =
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
 * drift. Paylink events carry amount ranges and a hashed link identifier (derived from the
 * on-chain initHash), so neither may promise that amounts are never sent nor that nothing is
 * chain-derived — "anonymized link identifier" is the honest phrasing.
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

const PAYLINK_PH_DOMAIN = "zkm/paylink-analytics/v1"

/**
 * Funnel join key, client stage. Creator and claimant both hold initHash, so both derive the same
 * value — but initHash is on-chain public, so this hash is chain-recomputable on its own. The
 * server's pepper is what actually breaks the join back to the paylink; this stage only keeps the
 * raw field off the wire.
 */
export async function paylinkPh(initHash: { toBuffer(): Uint8Array }): Promise<string> {
  const prefix = new TextEncoder().encode(PAYLINK_PH_DOMAIN)
  const bytes = initHash.toBuffer()
  const input = new Uint8Array(prefix.length + bytes.length)
  input.set(prefix)
  input.set(bytes, prefix.length)
  const digest = await crypto.subtle.digest("SHA-256", input)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")
}

export interface PaylinkEvent {
  stage: "created" | "claimed"
  flavor: "direct" | "email" | "zk"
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
  try {
    void fetch(`${analyticsUrl}/paylink-events`, {
      method: "POST",
      keepalive: true,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...event, app_version: appVersion }),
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
  | "user_not_registered"
  | "unknown"

/**
 * Paylink create/claim/reclaim labels, assigned by the normalizer in
 * `features/paylink/paylinkErrors.ts` — same closed-set rule: a label, never the message that
 * produced it. A STANDALONE set, not an extension of {@link FailureCode}: the paylink flows have
 * exactly one classifier, and this is its output. Labels shared with FailureCode (`wallet_locked`,
 * `popup_blocked`, …) are the same spelling on purpose — same cause, same dashboard bucket.
 */
export type PaylinkFailureCode =
  | "account_not_local"
  | "aud_not_allowed"
  | "chunk_load_failed"
  | "clock_skew"
  | "contract_missing"
  | "create_daily_cap"
  | "deposit_settling"
  | "deposit_unredeemed"
  | "email_claim_unsupported"
  | "email_claims_paused"
  | "email_mismatch"
  | "email_unverified"
  | "enclave_unreachable"
  | "jwk_rotated"
  | "jwk_unavailable"
  | "jwt_malformed"
  | "link_already_spent"
  | "link_expired"
  | "link_legacy"
  | "link_malformed"
  | "link_note_mismatch"
  | "link_tampered"
  | "network"
  | "node_unreachable"
  | "passkey_declined"
  | "passkey_missing"
  | "passkey_no_key_material"
  | "popup_blocked"
  | "proof_cache_corrupt"
  | "proof_stale"
  | "proof_stale_format"
  | "proof_wrong_account"
  | "proving_failed"
  | "reclaim_not_sender"
  | "reclaim_too_early"
  | "registry_unreachable"
  | "signin_cancelled"
  | "signin_failed"
  | "signin_state_mismatch"
  | "signin_timeout"
  | "sponsor_batch_too_large"
  | "sponsor_claim_stale"
  | "sponsor_daily_limit"
  | "sponsor_fee_cap"
  | "sponsor_not_subscribed"
  | "sponsor_policy_mismatch"
  | "sponsor_quote_stale"
  | "sponsor_unavailable"
  | "storage_full"
  | "tee_attestation"
  | "tx_no_receipt"
  | "unknown"
  | "user_cancelled"
  | "wallet_locked"
  | "wallet_not_ready"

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
