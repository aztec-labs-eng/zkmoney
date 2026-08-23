/**
 * Inbound-paylink handoff: /link stashes the fragment here and sends a signed-in visitor to Home,
 * where ClaimLinkModal replays it (ULT-671 page 6). sessionStorage so the prompt survives a
 * refresh but not the tab; cleared when the modal is declined, closed, or the claim settles.
 */
export const CLAIM_STASH_KEY = "obsidion.pending-claim"

/** sessionStorage-shaped seam. */
interface StringStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function stashClaimLink(fragment: string, store: StringStore = sessionStorage): void {
  store.setItem(CLAIM_STASH_KEY, fragment)
}

/** Non-destructive read — Home keeps prompting until the stash is explicitly cleared. */
export function peekClaimStash(store: StringStore = sessionStorage): string | null {
  return store.getItem(CLAIM_STASH_KEY)
}

/** With `fragment`, clears only that link — a settling claim must not drop a newer stash. */
export function clearClaimStash(fragment?: string, store: StringStore = sessionStorage): void {
  if (fragment !== undefined && store.getItem(CLAIM_STASH_KEY) !== fragment) return
  store.removeItem(CLAIM_STASH_KEY)
}
