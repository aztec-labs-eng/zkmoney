/**
 * The launch campaign's URL, from the value a build bakes. The campaign shares this origin, so the
 * value is normally its path (`/launch`), which every deployed and local pair uses. An absolute URL
 * names a campaign served elsewhere (the desktop launcher's loopback page reaches the hosted one):
 * https only, plus http://localhost for a local pair. Empty means no campaign.
 */

type CampaignEnv = Record<string, string | undefined>

export function resolveCampaignUrl(env: CampaignEnv): string {
  const url = env.VITE_CAMPAIGN_URL ?? ""
  if (!url) return ""
  if (url.startsWith("/")) {
    if (url.startsWith("//"))
      throw new Error(`VITE_CAMPAIGN_URL must be a path or an https URL: ${url}`)
    return url.replace(/\/$/, "")
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`VITE_CAMPAIGN_URL is not a path or a URL: ${url}`)
  }
  const local = parsed.protocol === "http:" && parsed.hostname === "localhost"
  if (parsed.protocol !== "https:" && !local) {
    throw new Error(
      `VITE_CAMPAIGN_URL must be https (http://localhost for a local pair), got ${url}`,
    )
  }
  return url.replace(/\/$/, "")
}

/** The campaign URL, for a build config. `VITE_ADMISSION_GATE` is accepted and arms nothing. */
export function assertCampaignEnv(env: CampaignEnv): void {
  resolveCampaignUrl(env)
}
