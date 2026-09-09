export const NAME_GRANT_STASH_KEY = "obsidion.name-grant"

interface NameGrantStash {
  handle: string
  token: string
}

/** sessionStorage-shaped seam. */
interface StringStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** The undecoded claim-route segment; callers apply the wallet's canonical tag normalizer. */
export function nameGrantRouteHandle(pathname: string): string | undefined {
  const encoded = /^\/claim\/([^/]+)\/?$/.exec(pathname)?.[1]
  if (!encoded) return undefined
  try {
    return decodeURIComponent(encoded)
  } catch {
    return undefined
  }
}

export function getNameGrant(
  handle: string,
  store: StringStore = window.sessionStorage,
): string | undefined {
  const raw = store.getItem(NAME_GRANT_STASH_KEY)
  if (!raw) return undefined
  try {
    const stash = JSON.parse(raw) as NameGrantStash
    return stash.handle === handle && typeof stash.token === "string" && stash.token.length > 0
      ? stash.token
      : undefined
  } catch {
    return undefined
  }
}

/**
 * Capture a grant before the router or an onboarding redirect can drop it, then remove the bearer
 * credential from the visible URL. The stash remains scoped to the name from the inbound route.
 */
export function stashInboundNameGrant(handle?: string): void {
  const params = new URLSearchParams(window.location.search)
  if (!params.has("grant")) return

  const token = params.get("grant")
  if (handle && token) {
    const stash: NameGrantStash = { handle, token }
    window.sessionStorage.setItem(NAME_GRANT_STASH_KEY, JSON.stringify(stash))
  }

  params.delete("grant")
  const search = params.toString()
  window.history.replaceState(
    window.history.state,
    "",
    `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`,
  )
}
