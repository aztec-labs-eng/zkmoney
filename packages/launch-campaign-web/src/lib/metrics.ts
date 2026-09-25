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
/** The campaign side of the shared-PostHog funnel. Adding a name here requires the same name in
 * zkmoney-api's FORWARDED_EVENTS (and its props in FORWARDED_PROPS) in the same change, or the
 * PostHog copy silently drops it. */
export type CampaignEvent =
  | "campaign_landing_view" // landing screen rendered — props: source, page
  | "campaign_signin_view" // returning-browser sign-in page, once per visit — props: source
  | "campaign_reminder_clicked" // reminder email's claim link opened — props: source
  | "campaign_name_checked" // first availability verdict of the visit — props: status
  | "campaign_reserve_started" // reserve clicked, passkey ceremony begins
  | "campaign_reserved" // reserve succeeded — props: fee_waived
  | "campaign_reserve_failed" // reserve did not complete — props: code (closed set)
  | "campaign_queue_viewed" // queue hub rendered, once per visit
  | "campaign_granted_seen" // granted state rendered, once per visit
  | "campaign_verified_seen" // past-user verified success page rendered, once per visit
  | "campaign_tag_claimed_seen" // 3-of-3-friends Tag Claimed page rendered, once per visit
  | "campaign_launch_app_clicked" // "Launch app" CTA → wallet hand-off
  // One passkey step's result — props: passkey-web's closed vocabulary, which zkmoney-api stores
  // and forwards through its passkey projection instead of FORWARDED_PROPS.
  | "passkey_ceremony"

export type CampaignProps = Record<string, string | number | boolean | undefined>

/** Closed failure vocabulary for campaign_reserve_failed. Never free text. */
export type ReserveFailureCode = "taken" | "blocked" | "passkey_cancelled" | "retry"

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

const firedThisVisit = new Set<CampaignEvent>()

/** Once per page load — the funnel steps a re-render or screen bounce must not double-count. */
export function pingOncePerVisit(event: CampaignEvent, props?: CampaignProps): void {
  if (firedThisVisit.has(event)) return
  firedThisVisit.add(event)
  ping(event, props)
}

/** Test hook: pings dedupe per page load, so tests reset between cases. */
export function resetPingDedupe(): void {
  firedThisVisit.clear()
}
