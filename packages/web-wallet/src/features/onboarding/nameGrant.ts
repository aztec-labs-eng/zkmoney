import { normalizeTag } from "@obsidion/front-core"

const TOKEN_KEY = "obsidion.name-grant"
const HANDLE_KEY = "obsidion.name-grant-handle"

let inboundGrant: { token: string; handle?: string } | undefined

function storedGrant(): { token: string; handle?: string } | undefined {
  if (inboundGrant) return inboundGrant
  try {
    const token = window.sessionStorage.getItem(TOKEN_KEY)
    if (!token) return undefined
    return { token, handle: window.sessionStorage.getItem(HANDLE_KEY) ?? undefined }
  } catch {
    return undefined
  }
}

function writeGrant(grant: { token: string; handle?: string } | undefined): void {
  inboundGrant = grant
  try {
    if (grant) {
      window.sessionStorage.setItem(TOKEN_KEY, grant.token)
      if (grant.handle) window.sessionStorage.setItem(HANDLE_KEY, grant.handle)
      else window.sessionStorage.removeItem(HANDLE_KEY)
    } else {
      window.sessionStorage.removeItem(TOKEN_KEY)
      window.sessionStorage.removeItem(HANDLE_KEY)
    }
  } catch {
    // The in-memory grant still keeps this page's claim usable.
  }
}

export function stashInboundNameGrant(): void {
  const url = new URL(window.location.href)
  if (!url.searchParams.has("grant")) return

  const token = url.searchParams.get("grant") || undefined
  const route = /^\/claim\/([^/]+)\/?$/.exec(url.pathname)
  let handle: string | undefined
  try {
    handle = route ? normalizeTag(decodeURIComponent(route[1])) ?? undefined : undefined
  } catch {
    handle = undefined
  }
  if (token && handle) writeGrant({ token, handle })
  else if (!token) writeGrant(undefined)

  url.searchParams.delete("grant")
  window.history.replaceState(window.history.state, "", url)
}

export function nameGrantToken(handle?: string): string | undefined {
  const grant = storedGrant()
  if (grant && !grant.handle) {
    writeGrant(undefined)
    return undefined
  }
  return grant && (!handle || grant.handle === handle) ? grant.token : undefined
}

export function scopeNameGrant(handle: string, token: string): void {
  if (nameGrantToken(handle) === token) writeGrant({ token, handle })
}

export function clearNameGrant(handle?: string, token?: string): void {
  if (handle && !nameGrantToken(handle)) return
  if (token && nameGrantToken(handle) !== token) return
  writeGrant(undefined)
}
