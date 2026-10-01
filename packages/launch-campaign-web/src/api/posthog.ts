/**
 * Minimal server-side PostHog batch senders — the zkmoney-api discipline without the dependency:
 * no client SDK, person profiles and GeoIP disabled on every capture, one constant distinct_id
 * ("campaign") because server-side events must join to no person. An absent key for the selected
 * environment disables sending. Two flavors share the batch format: the facts sender for the
 * facts forwarder (ULT-776, day-truncated aggregate counts with stable uuids) and the event sender
 * for operational events (reminder emails) that carry a real timestamp.
 */

export interface FactEvent {
  event: string
  /** Stable per fact, so PostHog deduplicates a resent batch (factsForward.ts factUuid). */
  uuid: string
  /** Day-truncated ISO timestamp — facts never carry finer time than the day. */
  timestamp: string
  properties: Record<string, string | boolean>
}

export type FactsSender = (events: FactEvent[]) => Promise<void>

export interface ServerEvent {
  event: string
  properties: Record<string, string | boolean>
}

/** Fire-and-forget capture of operational server events, stamped with the send time. */
export type EventCapture = (events: ServerEvent[]) => Promise<void>

export const FACTS_DISTINCT_ID = "campaign"

interface PosthogTarget {
  key: string
  host: string
  environment: "staging" | "production"
}

interface BatchEvent {
  event: string
  /** Omitted for events PostHog may assign its own id. */
  uuid?: string
  timestamp: string
  properties: Record<string, string | boolean>
}

async function postBatch(target: PosthogTarget, events: BatchEvent[]): Promise<void> {
  if (events.length === 0) return
  const res = await fetch(`${target.host}/batch/`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      api_key: target.key,
      batch: events.map((e) => ({
        event: e.event,
        uuid: e.uuid,
        distinct_id: FACTS_DISTINCT_ID,
        timestamp: e.timestamp,
        properties: {
          ...e.properties,
          metrics_environment: target.environment,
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

export function createConfiguredPosthogFactsSender(config: PosthogTarget): FactsSender {
  const target = { ...config, host: config.host.replace(/\/$/, "") }
  return (events) => postBatch(target, events)
}

function resolvePosthogTarget(env: NodeJS.ProcessEnv): PosthogTarget | null {
  // Terraform sets CAMPAIGN_ENV on the Lambda; local runs default to staging metrics.
  const tier = env.CAMPAIGN_ENV ?? (env.AWS_LAMBDA_FUNCTION_NAME ? "" : "dev")
  if (!["dev", "staging", "prod"].includes(tier)) {
    throw new Error("CAMPAIGN_ENV must be dev, staging, or prod")
  }
  const environment = tier === "prod" ? "production" : "staging"
  const stagingKey = env.POSTHOG_STAGING_API_KEY?.trim()
  const productionKey = env.POSTHOG_PRODUCTION_API_KEY?.trim()
  if (productionKey && productionKey === stagingKey) {
    throw new Error("Staging and production PostHog keys must differ")
  }
  const key = environment === "production" ? productionKey : stagingKey
  if (!key) return null
  const prefix = environment === "production" ? "POSTHOG_PRODUCTION" : "POSTHOG_STAGING"
  const host = (
    env[`${prefix}_HOST`]?.trim() ||
    env.POSTHOG_HOST?.trim() ||
    "https://us.i.posthog.com"
  ).replace(/\/$/, "")
  return { key, host, environment }
}

export function createPosthogFactsSender(env = process.env): FactsSender | null {
  const target = resolvePosthogTarget(env)
  return target && createConfiguredPosthogFactsSender(target)
}

export function createPosthogEventSender(env = process.env): EventCapture | null {
  const target = resolvePosthogTarget(env)
  if (!target) return null
  return (events) =>
    postBatch(
      target,
      events.map((e) => ({ ...e, timestamp: new Date().toISOString() })),
    )
}
