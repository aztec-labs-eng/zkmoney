/**
 * Minimal server-side PostHog batch sender for the facts forwarder (ULT-776) — the zkmoney-api
 * discipline without the dependency: no client SDK, person profiles and GeoIP disabled on every
 * capture, one constant distinct_id ("campaign") because forwarded facts are aggregate counts
 * that must join to no person. Unset POSTHOG_API_KEY means forwarding is off.
 */

export interface FactEvent {
  event: string
  /** Day-truncated ISO timestamp — facts never carry finer time than the day. */
  timestamp: string
  properties: Record<string, string | boolean>
}

export type FactsSender = (events: FactEvent[]) => Promise<void>

export const FACTS_DISTINCT_ID = "campaign"

export function createPosthogFactsSender(env = process.env): FactsSender | null {
  const key = env.POSTHOG_API_KEY?.trim()
  if (!key) return null
  const host = (env.POSTHOG_HOST?.trim() || "https://us.i.posthog.com").replace(/\/$/, "")
  return async (events) => {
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
}
