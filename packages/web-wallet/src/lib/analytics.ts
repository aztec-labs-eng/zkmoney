import { bestEffortSync, WalletError } from "@obsidion/core/errors"
import { createUsage, deviceBaseId, type Usage } from "@obsidion/front-core"
import { createContext, useContext } from "react"
import type { DemoMode } from "../dev/demoFlag"
import { deviceStash } from "../platform/storage/rollupStorage"
import { removeOlderAnalyticsIds } from "../platform/storage/storageMigrations/analyticsIds"
import { tabStash } from "../platform/storage/tabStash"
import { createWalletPasskeys, type WalletPasskeys } from "./passkeyTelemetry"
import type { Landing } from "./trafficSource"

/** Every event the web wallet emits, grouped by funnel. */
export type AnalyticsEvent =
  // ── PXE boot ──
  | "pxe_boot_completed"
  | "pxe_boot_failed"
  // The default node booted on its own word because L1 gave no usable identity (`call`: which
  // read failed). `profile_rollup_skew`: the profile's rollupVersion differs from the pinned one,
  // which refuses boot.
  // Neither carries a URL or a raw error.
  | "node_identity_unverified"
  | "profile_rollup_skew"
  // Per-tx phase timings (sync/sim/enclave/witgen/proving), from the sdk benchmark registry.
  | "tx_timing"
  // Screen-action failures, reported by useAsyncAction for any named action.
  | "action_failed"
  // A Predicate verdict blocked a flow (`flow` prop only — never the address).
  | "screening_blocked"
  // Contact-send funnel (ULT-497/ULT-734): per-step drop-off (contact → amount → send) plus one
  // event per settled transfer with confirm-to-mine duration and the amount range. The per-phase
  // breakdown (sim/enclave/witgen/proving) rides tx_timing.
  | "send_contact_selected"
  | "send_amount_confirmed"
  | "send_submitted"
  // ── Paylink-create funnel (ULT-734) ── Per-step drop-off: screen → amount confirmed → create
  // clicked. Success rides the /paylink-events `created` stage; the gap between submitted and
  // created is the failure rate.
  | "paylink_create_opened"
  | "paylink_create_amount_confirmed"
  | "paylink_create_submitted"
  // A visitor with no account, on a link that can pay its own way out: which way they took it.
  | "paylink_visitor_chose"
  // A ticket signup that went on without its ticket: the network paused them under it.
  | "paylink_ticket_paused"
  // ── Pay-a-request funnel (ULT-734) ── `source` prop separates contact requests (XMTP row) from
  // request links. Amount ranges only; an any-amount link reports "any".
  | "request_created"
  | "request_opened"
  | "request_paid"
  | "request_declined"
  // ── Split bills ── `split_created` on the requester's device once a split is saved. Its shares
  // report through the request events above, with `split`.
  | "split_created"
  // ── Proving outcomes ── `proving_cancelled` = an accepted user cancellation or leaving an
  // unfinished attempt before handoff; `proving_abandoned` = page teardown during that attempt.
  // Normal background handoffs, completion, and failures end tracking without either event.
  // Both carry `flow` and the coarse `stage`; `retry_clicked` carries `flow`.
  // `proving_leave_prompted` = the browser's leave prompt was raised over a running proof; it
  // carries `flow`. Whether the user then left shows as a `proving_abandoned`, if any.
  | "proving_cancelled"
  | "proving_abandoned"
  | "proving_leave_prompted"
  | "retry_clicked"
  // ── Withdraw funnel (ULT-503) ── The screen emits the first three; the last two ride the
  // persisted record's own timestamps via the phase reporter in `withdrawFunnel.ts`, so an L1
  // wait that outlives the tab still reports on the next mount. `l1_wait_ms` is the headline.
  | "withdraw_opened"
  | "withdraw_confirmed"
  | "withdraw_submitted"
  | "withdraw_finalization_ready"
  | "withdraw_finalized"
  // Self-finalize: the user broadcast the portal call themselves instead of waiting on the relayer.
  | "withdrawal_self_finalized"
  | "withdrawal_swap_executed"
  | "withdrawal_swap_recovered"
  // ── Savings (wallet-features flows/savings/moveReports.ts) ── One per move into or out of
  // Savings this device made, once it landed: its `direction` and `vault`, never an amount.
  | "savings_move_completed"
  // ── SIPA deposit funnel (ULT-502) ── `deposit_address_shown` fires when an address becomes
  // visible (`pooled` separates a landed pool entry from an address still publishing); the resolve
  // pair times the address's resolve and the publish pair the sponsored broadcast behind it. Stage
  // laps ride deposit_resolve_stage. No event ever carries the address.
  | "deposit_sheet_opened"
  | "deposit_address_shown"
  | "address_resolve_started"
  | "deposit_resolve_stage"
  | "address_resolve_succeeded"
  | "address_resolve_failed"
  | "address_published"
  | "address_publish_failed"
  // The address was shown before any rail could pay for its broadcast (`reason` is the
  // registration's pending state); the sync loop sends it later.
  | "address_publish_deferred"
  | "deposit_funded"
  | "deposit_swept"
  | "deposit_self_swept"
  | "deposit_recovered"
  // ── Investments ── The screen and an investing asset's page, each once per mount, and each coin
  // picked in Add money: its `coin`, its `network` and the `asset` it lands in. The deposit and
  // withdraw events above carry `asset` too: `main`, or the investing asset's profile id.
  | "invest_opened"
  | "invest_asset_opened"
  | "deposit_coin_picked"
  // The registration terms the user accepted, and whether they chose to pay the deposit.
  | "registration_terms_accepted"
  // ── Find my passkey by tag ── The L1 read found the tag's credential (`more_keys`: the account
  // holds more than the one pinned). Every other by-tag outcome is an action_failed with its own
  // code under action `enter:by-tag`.
  | "passkey_by_tag_lookup_resolved"
  // ── Passkeys ── One per passkey attempt, in the closed vocabulary `@obsidion/passkey-web` owns.
  | "passkey_ceremony"
  // One per backup passkey add attempt and per backup passkey sign-in (lib/backupPasskeyTelemetry.ts).
  | "backup_passkey_add"
  | "backup_passkey_sign_in"
  // Sent when a saved backup rotation fails its check (lib/backupPasskeyTelemetry.ts).
  | "backup_rotation_unreadable"
  // ── Backup passkey funnel (wallet-features flows/backupPasskey/backupFunnel.ts) ── The sheet's
  // screens and taps, and Account history. `backup_rotation_phase` and `backup_recovery` ride the
  // saved attempt, so a step reached with the sheet closed still reports.
  | "backup_sheet_opened"
  | "backup_add_tapped"
  | "backup_add_checked"
  | "backup_intro_answered"
  | "backup_place_chosen"
  | "backup_pay_submitted"
  | "backup_rotation_phase"
  | "backup_step_failed"
  | "backup_cancelled"
  | "backup_failure_answered"
  | "backup_leave_prompted"
  | "backup_block_action"
  | "backup_delayed"
  | "backup_recovery"
  | "account_history_checked"
  | "account_history_move_ended"
  // ── v5 to v6 upgrade funnel (wallet-features/src/flows/migration/useMigrationFunnel.ts) ──
  | "migration_prompted"
  | "migration_started"
  | "migration_stage"
  | "migration_step_failed"
  | "migration_resumed"
  | "migration_completed"
  // ── 2026 Wrapped (ui/wrapped) ── The Accounts pill shown (once per page load), Watch video and
  // Dismiss; how far the video played (`depth`), Share on X, and a failed load (`attempt`). The
  // post's URL is never sent.
  | "wrapped_shown"
  | "wrapped_opened"
  | "wrapped_watched"
  | "wrapped_shared"
  | "wrapped_dismissed"
  | "wrapped_failed"

/**
 * The onboarding stream (internal-docs/analytics/signup-funnel-events.md): sent on the signup platform
 * whatever the consent answer, with no identifier. zkmoney-api's ONBOARDING_EVENT_PROPS holds
 * each event's closed props.
 */
export type OnboardingEvent =
  // A visitor with no account opened a signup, login, payment-link or request page (`page`), once
  // per tab.
  | "landing_viewed"
  // The signup screen, once per tab.
  | "onboarding_started"
  // The login screen once per tab, then each login's outcome (`method`; `code` on a failure).
  | "login_opened"
  | "login_succeeded"
  | "login_failed"
  // Each "Create Account" click (`attempt` 1 or 2+), and the claim server's drawn tag (`shuffle` on a
  // re-roll).
  | "onboarding_create_attempted"
  | "onboarding_tag_drawn"
  // A signup step (`step` draw, account or claim) ended without its result. Passkey failures are
  // passkey_ceremony's.
  | "onboarding_failed"
  // The Choose your name sheet: opened (`screen`), and the route taken to claim a name (`route`).
  // onboarding_handle_checked carries the sheet's availability verdict.
  | "name_sheet_opened"
  | "name_route_chosen"
  | "onboarding_handle_checked"
  // A past-user check's end: its `outcome`, and whether it earned a paylink that can still be
  // claimed (`link`).
  | "past_user_check"
  // The account is saved, at the claim; `route` is how its tag was got.
  | "onboarding_account_created"
  // `tag_claimed` means CONFIRMED on the Registry. A submitted op fires it from the detection tick
  // with custody_to_confirmed_ms from the durable record, so it never needs cross-session pairing.
  | "onboarding_tag_claimed"
  | "onboarding_oxide_stage"
  // The ticket proof's phases (wasm, witness, backend, proof) and the device class.
  | "golden_ticket_proof"
  // `named` separates tag-claiming completions from nameless wallets, which skip the tag events.
  | "onboarding_completed"
  // A finished signup leaving for the wallet, once per account.
  | "wallet_entered"
  // The registration deposit: shown → funded → swept, plus the lapse of a quote that ran out
  // unfunded. No event carries an address or an amount.
  // The deposit screen opened while the registration is unpaid.
  | "registration_deposit_opened"
  | "registration_deposit_shown"
  | "registration_deposit_funded"
  | "registration_deposit_swept"
  | "registration_lapsed"
  // The in-app browser card (telemetry/inAppCardTelemetry.ts): its first display per page
  // load per moment, and each control tapped.
  | "onboarding_in_app_shown"
  | "onboarding_in_app_exit"
  // The sign-up sheet's hand-off to the phone (telemetry/phoneHandoffTelemetry.ts): every showing of
  // its QR code, and each control tapped.
  | "onboarding_phone_handoff_shown"
  | "onboarding_phone_handoff_exit"
  // The all-user daily count (wallet-features' flows/identity/walletOpenedReport.ts): at most one
  // per browser per UTC day, once a wallet's account opens. No props.
  | "wallet_opened"

export type AnalyticsProps = Record<string, string | number | boolean | undefined>

/** Absent URL (dev/e2e) disables analytics entirely: fireEvent no-ops. */
export const analyticsUrl = (import.meta.env.VITE_ZKMONEY_API_URL as string | undefined)?.replace(
  /\/$/,
  "",
)

/** Build identity, so a funnel regression can be pinned to a deploy. "dev" for un-baked builds. */
export const appVersion = (import.meta.env.VITE_APP_VERSION as string | undefined) ?? "dev"

/**
 * Consent prompt. What a yes shares and what no answer turns off (the onboarding counts and the daily
 * wallet count) are spelled out under the Settings toggle and on the docs privacy page. Paylink events
 * carry amount ranges and a hashed link identifier, so no copy may promise that amounts are never sent.
 */
export const ANALYTICS_CONSENT_COPY = "Help us improve zk.money by sharing usage data."

/** Coarse breakpoint bucket stamped on every event — mobile/tablet/desktop split, nothing finer. */
export function viewportBucket(): "sm" | "md" | "lg" {
  const w = window.innerWidth
  return w <= 640 ? "sm" : w <= 1080 ? "md" : "lg"
}

/** The attempt flows the signup wizard opens. A result carrying one of these is a signup result. */
const SIGNUP_FLOWS: ReadonlySet<string> = new Set(["onboarding"])

/** The acquisition steps: each carries the landing's `channel` and `source`. */
export const ATTRIBUTED_EVENTS: ReadonlySet<OnboardingEvent> = new Set<OnboardingEvent>([
  "landing_viewed",
  "onboarding_started",
  "onboarding_create_attempted",
  "onboarding_failed",
  "onboarding_account_created",
  "past_user_check",
  "onboarding_completed",
  "wallet_entered",
  "login_opened",
  "login_succeeded",
  "login_failed",
])

export type LandingPage =
  | "signup"
  | "login"
  | "paylink"
  | "request_link"
  | "split_link"
  | "pay_page"

/**
 * The page's analytics: its sends, the consent they read, and what it counted once. The wallet's
 * entry builds one and gives it to the Page. Demo mode (`?demo`) sends nothing whatever the
 * consent: fixture-driven UI reviews and recordings must never pollute real metrics.
 */
export interface Analytics
  extends Pick<Usage, "bindConsent" | "enabled" | "sessionId" | "reportId"> {
  /**
   * The raw base id, for display and copy only (Settings → Support ID, ULT-741). Revealing it to
   * support is the user's deliberate act of joining their event and error-report histories —
   * support recomputes both derivations from it. Code must never put this value on the wire.
   */
  baseMetricsId(): string
  /** The first page a visitor with no account sees in a tab. */
  reportLanding(page: LandingPage): void
  /**
   * An event the signup flow sends before it can ask for consent, or the daily wallet ping, on the
   * signup platform (`Usage.signupEvent`). An acquisition step carries the landing's attribution.
   */
  fireOnboardingEvent(event: OnboardingEvent, props?: AnalyticsProps): void
  /** A consented event (`Usage.event`), stamped with the viewport's bucket. */
  fireEvent(event: AnalyticsEvent, props?: AnalyticsProps): void
  firePaylinkEvent: Usage["paylinkEvent"]
  /** True the first time `name` is asked for in this tab; tabs without storage answer true per page. */
  firstInTab(name: string): boolean
  /** True the first time `key` is asked for on this page. */
  firstInPage(key: string): boolean
  readonly landing: Landing
  readonly passkeys: WalletPasskeys
  /** The page's sends to zkmoney-api, which a report the user submits goes through. */
  readonly usage: Usage
}

export function createAnalytics(landing: Landing, demo: Pick<DemoMode, "active">): Analytics {
  const baseId = deviceBaseId(deviceStash, removeOlderAnalyticsIds)
  const usage = createUsage({
    target: { url: analyticsUrl, platform: "web", signupPlatform: "web-signup", appVersion },
    live: () => !demo.active(),
    baseId,
  })
  const asked = new Set<string>()
  const firstInPage = (key: string): boolean => {
    if (asked.has(key)) return false
    asked.add(key)
    return true
  }
  const firstInTab = (name: string): boolean => {
    const key = `zkm.once.${name}` as const
    const stashed = () => {
      if (tabStash.get(key)) return false
      tabStash.set(key, "1")
      return true
    }
    return bestEffortSync("storage.unavailable", stashed, undefined) ?? firstInPage(key)
  }
  const fireOnboardingEvent = (event: OnboardingEvent, props?: AnalyticsProps): void =>
    usage.signupEvent(
      event,
      ATTRIBUTED_EVENTS.has(event) ? { ...props, ...landing.attribution() } : props,
    )
  const fireEvent = (event: AnalyticsEvent, props?: AnalyticsProps): void => {
    // A passkey result the signup flow opened takes the identifier-free channel instead.
    if (
      event === "passkey_ceremony" &&
      typeof props?.flow === "string" &&
      SIGNUP_FLOWS.has(props.flow)
    )
      return usage.signupEvent(event, props)
    if (usage.enabled()) usage.event(event, { viewport: viewportBucket(), ...props })
  }
  return {
    bindConsent: usage.bindConsent,
    enabled: usage.enabled,
    sessionId: usage.sessionId,
    reportId: usage.reportId,
    baseMetricsId: baseId,
    reportLanding(page) {
      if (firstInTab("landing_viewed")) fireOnboardingEvent("landing_viewed", { page })
    },
    fireOnboardingEvent,
    fireEvent,
    firePaylinkEvent: usage.paylinkEvent,
    firstInTab,
    firstInPage,
    landing,
    passkeys: createWalletPasskeys((props) => fireEvent("passkey_ceremony", props)),
    usage,
  }
}

/** The wallet's entry provides its `Analytics` to every view under it. */
export const AnalyticsContext = createContext<Analytics | null>(null)

export function useAnalytics(): Analytics {
  const analytics = useContext(AnalyticsContext)
  if (!analytics)
    throw new WalletError("invariant", "A view rendered outside the wallet's analytics")
  return analytics
}
