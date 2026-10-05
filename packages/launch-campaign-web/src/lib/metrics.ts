/**
 * Identifier-free campaign funnel pings (ULT-774).
 *
 * Every ping is a bare count: no id, no cookie (`credentials: "omit"`), closed prop sets, and no
 * free text. That is what makes the consent answer "none needed" — the pings process no personal
 * data, the same footing as the paylink-web landing beacon (ULT-736). The decision is recorded in
 * README "Analytics and consent".
 *
 * zkmoney-api ingest requires x-metrics-key, so pings use the wallet CDN's /svc/usage proxy.
 * Its exact /events and /error-reports POST paths bypass page basic auth on the wallet alias;
 * the proxy adds the ingest key server-side. text/plain keeps the POST CORS-simple (no preflight),
 * keepalive survives navigation, and the proxy returns no Access-Control-Allow-Origin — the
 * response is unreadable by design, so this module is fire-and-forget by construction.
 */
import type { RegistrationKind } from "@obsidion/core/types"
import type { PasskeyOs } from "@obsidion/passkey-web"

/** The campaign side of the shared-PostHog funnel. Adding a name here requires the same name in
 * zkmoney-api's FORWARDED_EVENTS (and its props in FORWARDED_PROPS) in the same change, or the
 * PostHog copy silently drops it. */
export type CampaignEvent =
  | "campaign_landing_view" // landing screen rendered — props: source, page, EscapeMark
  | "campaign_reminder_clicked" // reminder email's claim link opened — props: source
  | "campaign_name_checked" // first availability verdict of the visit — props: status
  // One reservation attempt (src/lib/reserveAttempts.ts) — props: attempt; the outcomes add theirs.
  | "campaign_reserve_attempted" // Continue or a Try again that re-runs the entry or the reserve
  | "campaign_reserve_started" // the attempt passed the device checks; the passkey ceremony begins
  // The claim server reserved the tag — props: fee_waived (the quote then), EscapeMark.
  | "campaign_reserved"
  | "campaign_reserve_failed" // the attempt ended without a reservation — props: code
  | "campaign_queue_viewed" // Tag Reserved rendered, once per visit
  | "campaign_granted_seen" // operator-granted screen rendered, once per visit
  | "campaign_verified_seen" // past-user verified success page rendered, once per visit
  | "campaign_tag_claimed_seen" // referral-earned Tag Claimed page rendered, once per visit
  | "campaign_wallet_handoff" // the page sends the user to the wallet — props: WalletHandoffProps
  // "Pick a different tag": the user signs out here to start over — props: screen (TagSwitchScreen)
  | "campaign_tag_switch_clicked"
  // The Granted screen's "Launch app" click in builds before campaign_wallet_handoff; nothing
  // sends it now. Listed so the dashboards can name the historical series.
  | "campaign_launch_app_clicked"
  // One passkey step's result — props: passkey-web's closed vocabulary, which zkmoney-api stores
  // and forwards through its passkey projection instead of FORWARDED_PROPS.
  | "passkey_ceremony"
  // The "open this in your browser" card in an app's built-in browser — props: InAppCardProps.
  | "campaign_in_app_shown" // once per page load per `when`
  | "campaign_in_app_exit" // one of the card's controls tapped — props: InAppCardProps + control
  // The help card after a laptop's passkey sheet closed with nothing saved — props: PhoneHelpProps.
  | "campaign_phone_help_shown" // every card shown
  | "campaign_phone_help_exit" // one of the card's controls tapped — props: + control
  | "campaign_phone_help_answer" // the one-tap answer to "What happened?" — props: + close_answer

export type CampaignProps = Record<string, string | number | boolean | undefined>

/** When the in-app card showed: before any request, after a failed try in a browser the rule
 * matched, or after a failure in a browser the rule missed (Android only). */
export type InAppCardWhen = "up_front" | "after_override" | "after_miss"
/** The platform and app whose built-in browser showed the card. */
export type InAppBrowser = "ios_x" | "ios_other" | "android_x" | "android_other"
export type InAppCardControl = "open_link" | "copy_link" | "try_anyway"
export type InAppCardProps = { when: InAppCardWhen; in_app: InAppBrowser }

/**
 * How a page load relates to a card's link: reached from the in-app card's link outside an app's
 * browser (`in_app_card`, with the app it came from when the link named one), a reservation inside
 * a matched app's browser, which only "Try here anyway" leads to, or a phone reached from the
 * laptop help card's link (`phone_link`).
 */
export type EscapeMark =
  | { via: "in_app_card"; in_app?: InAppBrowser }
  | { via: "try_anyway"; in_app: InAppBrowser }
  | { via: "phone_link" }

/** How long the closed passkey request was open, and the route chosen in the app before it. */
export type PhoneHelpSheetOpen = "under_10s" | "10s_plus"
export type PhoneHelpRoute = "phone_qr" | "security_key"
export type PhoneHelpControl = "try_again" | "phone_link" | "security_key" | "copy_link"
export type CloseAnswer = "no_phone" | "no_bluetooth" | "windows_hello" | "phone_failed" | "other"
export type PhoneHelpProps = {
  sheet_open: PhoneHelpSheetOpen
  sheet_route: PhoneHelpRoute
  os: PasskeyOs
}

/** Closed failure vocabulary for campaign_reserve_failed. Never free text. */
export type ReserveFailureCode =
  | "taken"
  | "blocked"
  | "passkey_cancelled"
  | "retry"
  // The device checks refused the attempt before any passkey prompt.
  | "passkey_phone_unreachable"
  // A passkey policy refused the ceremony; passkey_ceremony carries the reason.
  | "passkey_refused"
  // The user backed out of the phone check or the phone steps.
  | "preflight_cancelled"
  // The tag is reserved but the campaign could not record it. Follows campaign_reserved in the
  // same attempt, so it is not an attempt outcome.
  | "completion_failed"

/** The screens a claim hand-off leaves from: every screen with a wallet CTA. */
export type ClaimHandoffScreen = "tag_reserved" | "granted" | "verified" | "tag_claimed"
/** The screens with a Sign in link. `name_sheet` is the tag picker over the landing page. */
export type SignInScreen = "landing" | "verified" | "name_sheet"

/** The screens with "Pick a different tag". */
export type TagSwitchScreen = "tag_reserved" | "granted" | "tag_claimed"

/**
 * A departure to the claim wizard. `account` is what the campaign knows at departure: `new` hands
 * an unregistered tag to the wizard, `existing` a tag already registered to the user's account.
 * `trigger: "auto"` is a departure nobody clicked. `kind` is the route the hand-off carries.
 */
export type ClaimDeparture =
  | { trigger: "click"; account: "new"; screen: ClaimHandoffScreen; kind: RegistrationKind }
  | { trigger: "auto"; account: "existing"; screen: ClaimHandoffScreen }

/**
 * Why a departure carries no sealed material. `sign_in` and `no_material` are by design: a sign-in
 * link carries none, and a page load that derived no passkey has none to seal.
 */
export type PlainHandoffReason =
  | "sign_in"
  | "no_material"
  // The page holds material, but no seal of it was ready at the click.
  | "seal_pending"
  // Sealing failed (no WebCrypto).
  | "seal_failed"
  // The campaign and wallet hosts share no cookie domain.
  | "no_shared_domain"
  // Sealing threw at the click.
  | "error"

/** How the departure's link carries the passkey material. The selection, not its receipt. */
export type HandoffTransport =
  | { transport: "sealed" }
  | { transport: "plain"; plain_reason: PlainHandoffReason }

/** Props of campaign_wallet_handoff: a claim departure, or a Sign in click. */
export type WalletHandoffProps =
  | (ClaimDeparture & HandoffTransport)
  | {
      trigger: "click"
      account: "existing"
      screen: SignInScreen
      transport: "plain"
      plain_reason: "sign_in"
    }

/** Only the prod campaign reports through the prod wallet origin; staging, previews, and local
 * dev all land in staging, so prod data never takes their noise. VITE_ZKMONEY_API_URL overrides
 * both (dev against a local zkmoney-api). */
export function metricsBaseUrl(): string {
  const override = import.meta.env.VITE_ZKMONEY_API_URL
  if (override) return String(override).replace(/\/$/, "")
  // Deployment tooling selects metrics explicitly; Vite build mode does not select production.
  const isProd = !import.meta.env.DEV && import.meta.env.VITE_METRICS_ENVIRONMENT === "production"
  return isProd ? "https://wallet.zk.money/svc/usage" : "https://wallet.staging.zk.money/svc/usage"
}

/** Shared fire-and-forget door for /events and /error-reports. */
export function postUsage(path: string, body: unknown): void {
  try {
    void fetch(metricsBaseUrl() + path, {
      method: "POST",
      keepalive: true,
      credentials: "omit",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify(body),
    }).catch(() => {})
  } catch {
    // A ping must never break the flow that fired it.
  }
}

export function ping(event: CampaignEvent, props?: CampaignProps): void {
  postUsage("/events", {
    event,
    platform: "campaign-web",
    // Bare page revision: "1" is in the API's exact FORWARDED_APP_VERSIONS allowlist.
    app_version: "1",
    props: props ?? {},
  })
}

const firedThisVisit = new Set<string>()

/**
 * Once per page load — the funnel steps a re-render or screen bounce must not double-count. `key`
 * splits the once-ness where one event stands for several moments of a visit.
 */
export function pingOncePerVisit(event: CampaignEvent, props?: CampaignProps, key?: string): void {
  const dedupe = key === undefined ? event : `${event}:${key}`
  if (firedThisVisit.has(dedupe)) return
  firedThisVisit.add(dedupe)
  ping(event, props)
}

/** Test hook: pings dedupe per page load, so tests reset between cases. */
export function resetPingDedupe(): void {
  firedThisVisit.clear()
}
