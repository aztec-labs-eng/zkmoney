/**
 * What one tab keeps across its own reloads: a claim link and its ticket marker, a connect packet,
 * the signup before its passkey, a past user's check, link reads, once-per-tab marks, the boot's
 * reload count, a log-out until the signed-out page shows, and the dev keys.
 */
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

/** Values one tab keeps across its own navigations and reloads, gone once the tab closes. */
export const tabStash = {
  get: (key: TabKey): string | null => sessionStorage.getItem(key),
  set: (key: TabKey, value: string): void => sessionStorage.setItem(key, value),
  remove: (key: TabKey): void => sessionStorage.removeItem(key),
}
