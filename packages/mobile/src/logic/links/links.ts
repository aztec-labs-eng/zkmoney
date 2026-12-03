/**
 * The paylink the claim sheet shows: the app's one entry to a claim. The page holds the link and
 * its fragment, a bearer secret, and the app holds only the id the page gave it (docs/mobile/README.md,
 * "Claiming a paylink").
 *
 * Whatever hands the app a paylink calls `claim` with the page's id: the scanner, its paste field
 * and the top bar's search with `readScan`'s, and a link the phone opened the app with, with
 * `openLink`'s. Root shows the claim sheet over whatever shows while `get` holds a paylink. The
 * other kinds `openLink` answers go elsewhere: a `pay` link opens Send on its tag, as a scanned
 * one does.
 */
export interface ClaimRequest {
  /** The page's id for the paylink. */
  id: string
  /**
   * Hands the link to the phone's browser, which claims it when the phone holds no account. Only for
   * a link the phone opened the app with: a scanned or pasted paylink offers no way on there.
   */
  openInBrowser?: () => void
  /** Hears the sheet go, once the page has dropped the link: closed, or replaced by a newer one. */
  onClose?: () => void
  /** Wallet carries the link's claim: the sheet is gone, and the page keeps the link until `close`. */
  carried?: true
}

export interface Links {
  /** The paylink whose claim sheet shows. */
  get(): ClaimRequest | undefined
  subscribe(listener: () => void): () => void
  /**
   * Shows the claim sheet on `request`. A newer paylink replaces the one that shows, which closes as
   * if the person closed it. The same id again only takes the new callbacks.
   */
  claim(request: ClaimRequest): void
  /** Closes the sheet on `id`, when it shows: the page drops the link, then `onClose` hears it. */
  close(id: string): void
  /**
   * Hands the claim of `id` to Wallet: the sheet goes, and the page keeps the link, since dropping
   * it would stop the claim. `claim` shows the sheet again, and `close` drops it.
   */
  carry(id: string): void
}

/** The claim sheet's paylink. `closeLink` has the page drop a link the sheet no longer shows. */
export function createLinks(closeLink: (id: string) => void): Links {
  let shown: ClaimRequest | undefined
  const listeners = new Set<() => void>()
  const show = (next: ClaimRequest | undefined) => {
    const gone = shown
    shown = next
    if (gone && gone.id !== next?.id) {
      closeLink(gone.id)
      gone.onClose?.()
    }
    for (const listener of listeners) listener()
  }
  return {
    get: () => shown,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    claim: show,
    close(id) {
      if (shown?.id === id) show(undefined)
    },
    carry(id) {
      if (shown?.id === id && !shown.carried) show({ ...shown, carried: true })
    },
  }
}
