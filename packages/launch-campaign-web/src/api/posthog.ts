/**
 * Minimal server-side PostHog batch sender for the facts forwarder (ULT-776) — the zkmoney-api
 * discipline without the dependency: no client SDK, person profiles and GeoIP disabled on every
 * capture, one constant distinct_id ("campaign") because forwarded facts are aggregate counts
 * that must join to no person. An absent key for the selected environment disables forwarding.
 */

export interface FactEvent {
  event: string
  /** Day-truncated ISO timestamp — facts never carry finer time than the day. */
  timestamp: string
  properties: Record<string, string | boolean>
}

export type FactsSender = ((events: FactEvent[]) => Promise<void>) & { notBefore?: string }

export const FACTS_DISTINCT_ID = "campaign"

export function createPosthogFactsSender(env = process.env): FactsSender | null {
  // Terraform sets CAMPAIGN_ENV on the Lambda; local runs default to staging metrics.
  const tier = env.CAMPAIGN_ENV ?? (env.AWS_LAMBDA_FUNCTION_NAME ? "" : "dev")
  if (!["dev", "staging", "prod"].includes(tier)) {
    throw new Error("CAMPAIGN_ENV must be dev, staging, or prod")
  }
  const environment = tier === "prod" ? "production" : "staging"
  const stagingKey = env.POSTHOG_STAGING_API_KEY?.trim() || env.POSTHOG_API_KEY?.trim()
  const productionKey = env.POSTHOG_PRODUCTION_API_KEY?.trim()
  if (
    productionKey &&
    [env.POSTHOG_API_KEY?.trim(), env.POSTHOG_STAGING_API_KEY?.trim()].includes(productionKey)
  ) {
    throw new Error("Staging and production PostHog keys must differ")
  }
  const key = environment === "production" ? productionKey : stagingKey
  if (!key) return null
  let notBefore: string | undefined
  if (environment === "production") {
    const since = env.POSTHOG_PRODUCTION_SINCE ?? ""
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(since) ||
      !Number.isFinite(Date.parse(since))
    ) {
      throw new Error("POSTHOG_PRODUCTION_SINCE must be a UTC ISO timestamp")
    }
    notBefore = new Date(since).toISOString()
  }
  const prefix = environment === "production" ? "POSTHOG_PRODUCTION" : "POSTHOG_STAGING"
  const host = (
    env[`${prefix}_HOST`]?.trim() ||
    env.POSTHOG_HOST?.trim() ||
    "https://us.i.posthog.com"
  ).replace(/\/$/, "")
  const send: FactsSender = async (events) => {
    if (events.length === 0) return
    const res = await fetch(`${host}/batch/`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        api_key: key,
        batch: events.map((e) => ({
          event: e.event,
          distinct_id: FACTS_DISTINCT_ID,
          timestamp: e.timestamp,
          properties: {
            ...e.properties,
            metrics_environment: environment,
            $process_person_profile: false,
            $process_person_profiles: false,
            $geoip_disable: true,
          },
        })),
      }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) throw new Error(`posthog batch failed: ${res.status}`)
  }
  send.notBefore = notBefore
  return send
}
