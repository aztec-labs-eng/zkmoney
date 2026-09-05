/**
 * The campaign the wallet trusts. One URL (`VITE_CAMPAIGN_URL`) feeds the admission verify call,
 * the hand-off anchor tier, and the origin the bridge page accepts material from. The admission
 * gate arms on its own flag (`VITE_ADMISSION_GATE`), and a build that arms it must name a campaign
 * it can reach over https (localhost allowed for a local pair). Shared by the Vite configs, which
 * check a build before it starts, and the runtime config, which checks again at startup.
 */

/** The campaign's origin, or "" when no campaign is configured. A malformed URL throws. */
export function campaignOriginFrom(url: string | undefined): string {
  if (!url) return ""
  return new URL(url).origin
}

/** Whether the admission gate is armed; refuses a gate with no campaign that could answer it. */
export function admissionGateFrom(env: Record<string, string | undefined>): boolean {
  const armed = env.VITE_ADMISSION_GATE === "true"
  if (!armed) return false
  const url = env.VITE_CAMPAIGN_URL
  if (!url)
    throw new Error(
      "VITE_ADMISSION_GATE=true needs VITE_CAMPAIGN_URL, the campaign that answers it",
    )
  const parsed = new URL(url)
  if (parsed.protocol !== "https:" && parsed.hostname !== "localhost") {
    throw new Error(`VITE_ADMISSION_GATE=true needs an https campaign URL, got ${url}`)
  }
  return true
}

/** Everything a build checks before it bakes: the origin parses, and an armed gate has a campaign. */
export function assertCampaignEnv(env: Record<string, string | undefined>): void {
  campaignOriginFrom(env.VITE_CAMPAIGN_URL)
  admissionGateFrom(env)
}
