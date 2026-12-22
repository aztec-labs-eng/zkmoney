export type TabKey =
  | "obsidion.pending-claim"
  | "obsidion.pending-claim.ticket"
  | "obsidion.pending-claim.past-user"
  | "obsidion.pending-connect"
  | `obsidion.name-grant${string}`
  | "obsidion.drawn-offer"
  | `obsidion.tag-${string}`
  | "zkm.pastUserVerified.v2"
  | `zkm.pastUserCheck.${string}`
  | `obsidion.link-read:${string}`
  | `zkm.once.${string}`
  | "pxeBoot.downloadReloads"
  | "webwallet.demo"
  | "webwallet.loggingOut"
  | "webwallet.preview-config-draft"
  | "webwallet.preview-features-draft"

export const tabStash = {
  get: (key: TabKey): string | null => sessionStorage.getItem(key),
  set: (key: TabKey, value: string): void => sessionStorage.setItem(key, value),
  remove: (key: TabKey): void => sessionStorage.removeItem(key),
}
