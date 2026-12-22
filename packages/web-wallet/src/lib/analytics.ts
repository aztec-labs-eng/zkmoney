import { bestEffortSync, WalletError } from "@obsidion/core/errors"
import { createUsage, deviceBaseId, type Usage } from "@obsidion/front-core"
import { createContext, useContext } from "react"
import type { DemoMode } from "../dev/demoFlag"
import { deviceStash } from "../platform/storage/rollupStorage"
import { removeOlderAnalyticsIds } from "../platform/storage/storageMigrations/analyticsIds"
import { tabStash } from "../platform/storage/tabStash"
import { createWalletPasskeys, type WalletPasskeys } from "./passkeyTelemetry"
import type { Landing } from "./trafficSource"

export type AnalyticsEvent =
  | "pxe_boot_completed"
  | "pxe_boot_failed"
  | "node_identity_unverified"
  | "profile_rollup_skew"
  | "tx_timing"
  | "action_failed"
  | "screening_blocked"
  | "send_contact_selected"
  | "send_amount_confirmed"
  | "send_submitted"
  | "paylink_create_opened"
  | "paylink_create_amount_confirmed"
  | "paylink_create_submitted"
  | "paylink_visitor_chose"
  | "paylink_ticket_paused"
  | "request_created"
  | "request_opened"
  | "request_paid"
  | "request_declined"
  | "split_created"
  | "proving_cancelled"
  | "proving_abandoned"
  | "proving_leave_prompted"
  | "retry_clicked"
  | "withdraw_opened"
  | "withdraw_confirmed"
  | "withdraw_submitted"
  | "withdraw_finalization_ready"
  | "withdraw_finalized"
  | "withdrawal_self_finalized"
  | "withdrawal_swap_executed"
  | "withdrawal_swap_recovered"
  | "savings_move_completed"
  | "deposit_sheet_opened"
  | "deposit_address_shown"
  | "address_resolve_started"
  | "deposit_resolve_stage"
  | "address_resolve_succeeded"
  | "address_resolve_failed"
  | "address_published"
  | "address_publish_failed"
  | "address_publish_deferred"
  | "deposit_funded"
  | "deposit_swept"
  | "deposit_self_swept"
  | "deposit_recovered"
  | "invest_opened"
  | "invest_asset_opened"
  | "deposit_coin_picked"
  | "registration_terms_accepted"
  | "passkey_by_tag_lookup_resolved"
  | "passkey_ceremony"
  | "backup_passkey_add"
  | "backup_passkey_sign_in"
  | "backup_rotation_unreadable"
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
  | "migration_prompted"
  | "migration_started"
  | "migration_stage"
  | "migration_step_failed"
  | "migration_resumed"
  | "migration_completed"
  | "wrapped_shown"
  | "wrapped_opened"
  | "wrapped_watched"
  | "wrapped_shared"
  | "wrapped_dismissed"
  | "wrapped_failed"

export type OnboardingEvent =
  | "landing_viewed"
  | "onboarding_started"
  | "login_opened"
  | "login_succeeded"
  | "login_failed"
  | "onboarding_create_attempted"
  | "onboarding_tag_drawn"
  | "onboarding_failed"
  | "name_sheet_opened"
  | "name_route_chosen"
  | "onboarding_handle_checked"
  | "past_user_check"
  | "onboarding_account_created"
  | "onboarding_tag_claimed"
  | "onboarding_oxide_stage"
  | "golden_ticket_proof"
  | "onboarding_completed"
  | "wallet_entered"
  | "registration_deposit_opened"
  | "registration_deposit_shown"
  | "registration_deposit_funded"
  | "registration_deposit_swept"
  | "registration_lapsed"
  | "onboarding_in_app_shown"
  | "onboarding_in_app_exit"
  | "onboarding_phone_handoff_shown"
  | "onboarding_phone_handoff_exit"
  | "wallet_opened"

export type AnalyticsProps = Record<string, string | number | boolean | undefined>

export const analyticsUrl = (import.meta.env.VITE_ZKMONEY_API_URL as string | undefined)?.replace(
  /\/$/,
  "",
)

export const appVersion = (import.meta.env.VITE_APP_VERSION as string | undefined) ?? "dev"

export const ANALYTICS_CONSENT_COPY = "Help us improve zk.money by sharing usage data."

export function viewportBucket(): "sm" | "md" | "lg" {
  const w = window.innerWidth
  return w <= 640 ? "sm" : w <= 1080 ? "md" : "lg"
}

const SIGNUP_FLOWS: ReadonlySet<string> = new Set(["onboarding"])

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

export interface Analytics
  extends Pick<Usage, "bindConsent" | "enabled" | "sessionId" | "reportId"> {
  baseMetricsId(): string
  reportLanding(page: LandingPage): void
  fireOnboardingEvent(event: OnboardingEvent, props?: AnalyticsProps): void
  fireEvent(event: AnalyticsEvent, props?: AnalyticsProps): void
  firePaylinkEvent: Usage["paylinkEvent"]
  firstInTab(name: string): boolean
  firstInPage(key: string): boolean
  readonly landing: Landing
  readonly passkeys: WalletPasskeys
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

export const AnalyticsContext = createContext<Analytics | null>(null)

export function useAnalytics(): Analytics {
  const analytics = useContext(AnalyticsContext)
  if (!analytics)
    throw new WalletError("invariant", "A view rendered outside the wallet's analytics")
  return analytics
}
