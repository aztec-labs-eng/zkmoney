/** The query mark a pot card's Chip in sets, so public/link-sw.js serves `/link` in a form X's sandbox allows. */
export const CARD_LINK_MARK = "card"

/** Installs that worker on `/link` only; a tab a pot card opens later finds it in place. */
export function registerCardLinkWorker(): void {
  if (!("serviceWorker" in navigator)) return
  void navigator.serviceWorker.register("/link-sw.js", { scope: "/link" }).catch(() => {})
}
