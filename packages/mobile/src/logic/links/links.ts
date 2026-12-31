/**
 * The link whose sheet shows: a paylink's claim sheet, a request link's sheet or a split link's. It
 * is the app's one entry to a claim or to paying a request link or a split's share. The page holds
 * the link and its fragment, and the app holds only the id the page gave it
 * (internal-docs/mobile/README.md, "Claiming a paylink", "Paying a request link" and "Paying a
 * split link").
 *
 * Whatever hands the app one of these links calls `show` with the page's id: the scanner, its paste
 * field and the top bar's search with `readScan`'s, and a link the phone opened the app with, with
 * `openLink`'s. Root shows the link's sheet over whatever shows while `get` holds a link. The other
 * kinds `openLink` answers go elsewhere: a `pay` link opens Send on its tag, as a scanned one does.
 */
export interface ShownLink {
  kind: "paylink" | "request" | "split"
  /** The page's id for the link. */
  id: string
  /**
   * Hands the link to the phone's browser, which claims or pays it when the phone holds no account.
   * Only for a link the phone opened the app with: a scanned or pasted link offers no way on there.
   */
  openInBrowser?: () => void
  /** Hears the sheet go, once the page has dropped the link: closed, or replaced by a newer one. */
  onClose?: () => void
  /** Wallet carries the link's claim: the sheet is gone, and the page keeps the link until `close`. */
  carried?: true
}

export interface Links {
  /** The link whose sheet shows: none while held. */
  get(): ShownLink | undefined
  subscribe(listener: () => void): () => void
  /**
   * Shows the sheet for `link`. A newer link replaces the one that shows, which closes as if the
   * person closed it. The same id again only takes the new callbacks.
   */
  show(link: ShownLink): void
  /** Closes the sheet on `id`, when it shows: the page drops the link, then `onClose` hears it. */
  close(id: string): void
  /**
   * While held, as while the pay sheet holds a payment the person confirmed, the newest link waits
   * unshown, and its sheet shows once released. A link's sheet over the pay sheet would close it,
   * and closing it drops a payment still queued.
   */
  hold(held: boolean): void
  /**
   * Hands the claim of `id` to Wallet: the sheet goes, and the page keeps the link, since dropping
   * it would stop the claim. `show` shows the sheet again, and `close` drops it.
   */
  carry(id: string): void
}

/**
 * The link whose sheet shows. `showLink` tells the page a link's sheet shows, so it reads the link,
 * and `closeLink` has the page drop a link no sheet shows any more.
 */
export function createLinks(
  closeLink: (id: string) => void,
  showLink: (id: string) => void,
): Links {
  let shown: ShownLink | undefined
  let held = false
  const listeners = new Set<() => void>()
  const heard = () => {
    for (const listener of listeners) listener()
  }
  const show = (next: ShownLink | undefined) => {
    const gone = shown
    shown = next
    if (gone && gone.id !== next?.id) {
      closeLink(gone.id)
      gone.onClose?.()
    }
    if (!held && next && next.id !== gone?.id) showLink(next.id)
    heard()
  }
  return {
    get: () => (held ? undefined : shown),
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    show,
    close(id) {
      if (shown?.id === id) show(undefined)
    },
    hold(on) {
      if (held === on) return
      held = on
      if (!on && shown && !shown.carried) showLink(shown.id)
      heard()
    },
    carry(id) {
      if (shown?.id === id && !shown.carried) show({ ...shown, carried: true })
    },
  }
}
