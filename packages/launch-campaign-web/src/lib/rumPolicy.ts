const SENSITIVE_ERROR_TEXT =
  /(?:https?:\/\/|wss?:\/\/|0x[a-f0-9]{40,}|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|\bbearer\s+|authorization|api[_-]?key|secret|paylink|\/invite\/|[?&](?:token|code|key|address|handle)=|\B@[a-z0-9_]{3,})/i

function errorMessage(event: ErrorEvent | PromiseRejectionEvent): string {
  if ("reason" in event) {
    if (event.reason instanceof Error) return event.reason.message
    return typeof event.reason === "string" ? event.reason : ""
  }
  return event.error instanceof Error ? event.error.message : event.message
}

function sourceFileIsSafe(filename: string, origin: string): boolean {
  if (!filename) return true
  try {
    const url = new URL(filename)
    return (
      url.origin === origin &&
      url.search === "" &&
      url.hash === "" &&
      /^\/assets\/[a-z0-9._-]+\.(?:js|mjs)$/i.test(url.pathname)
    )
  } catch {
    return false
  }
}

export function shouldIgnoreCampaignRumError(
  event: ErrorEvent | PromiseRejectionEvent,
  origin = globalThis.location?.origin ?? "http://localhost",
): boolean {
  if (SENSITIVE_ERROR_TEXT.test(errorMessage(event))) return true
  return "filename" in event && !sourceFileIsSafe(event.filename, origin)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function campaignRumHttpAllowlist(
  origin = globalThis.location?.origin ?? "http://localhost",
): RegExp[] {
  return [
    new RegExp(`^${escapeRegExp(origin)}\/api\/eligibility\/root$`),
    new RegExp(`^${escapeRegExp(origin)}\/api\/push\/public-key$`),
  ]
}

export function safeCampaignRumError(error: unknown): error is Error {
  return error instanceof Error && !SENSITIVE_ERROR_TEXT.test(error.message)
}

export type CampaignRumPage =
  | "campaign.landing"
  | "campaign.queue"
  | "campaign.verify_zk"
  | "campaign.verify_aztec"
  | "campaign.share_tag"
  | "campaign.invite"
  | "campaign.notifications"

export function campaignRumPage(
  screen: "landing" | "queue",
  flow: "verify-zk" | "verify-aztec" | "share-tag" | "invite" | "notifications" | null,
): CampaignRumPage {
  if (flow === "verify-zk") return "campaign.verify_zk"
  if (flow === "verify-aztec") return "campaign.verify_aztec"
  if (flow === "share-tag") return "campaign.share_tag"
  if (flow === "invite") return "campaign.invite"
  if (flow === "notifications") return "campaign.notifications"
  return screen === "queue" ? "campaign.queue" : "campaign.landing"
}
