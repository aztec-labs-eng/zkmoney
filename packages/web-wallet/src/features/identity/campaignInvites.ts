// The campaign's invite links for this wallet's account, fetched over the same signed, cookie-free
// scheme as the admission check (admission.ts): the campaign keys its users by the bootstrap EOA
// this wallet derives from the passkey, so a personal-sign proves which user's links to serve.

import { useEffect, useState } from "react"
import { CAMPAIGN_SHARE_POST_PREFIX } from "@obsidion/core/constants"
import { deriveBootstrapKey } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { admissionVerifyPreimage } from "./admission"

/** Mirrors INVITE_LINK_SOURCE_TYPE.GENERAL_INVITE in launch-campaign-web/lib/invite/constants.ts. */
const GENERAL_INVITE = "general-invite"

export interface InviteLinkInfo {
  sourceType: string
  url: string
  /** The public `@tag` form; null until the account holds a tag. */
  tagUrl: string | null
}

/** Links once known; `[]` once the campaign said this key never signed up there. */
let cached: InviteLinkInfo[] | null = null
let pending: Promise<InviteLinkInfo[] | null> | null = null

/** Test seam: forget the cached answer. */
export function resetInviteLinks(): void {
  cached = null
  pending = null
}

const FETCH_TIMEOUT_MS = 15_000

/**
 * Fetches the links once per page; a transport failure (null) retries on the next call, a
 * settled answer (links, or none for a key the campaign never saw) sticks. Null too without a
 * campaign configured or with the wallet locked.
 */
export function fetchInviteLinks(): Promise<InviteLinkInfo[] | null> {
  if (cached) return Promise.resolve(cached)
  const base = getConfig().campaignUrl.replace(/\/$/, "")
  if (!base) return Promise.resolve(null)
  pending ??= (async () => {
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), FETCH_TIMEOUT_MS)
    try {
      const msk = await getAuthService().getSecretKey()
      if (!msk) return null
      const bootstrap = deriveBootstrapKey(msk)
      const timestamp = Math.floor(Date.now() / 1000)
      const signature = await bootstrap.signMessage({
        message: admissionVerifyPreimage(bootstrap.address, timestamp),
      })
      const res = await fetch(`${base}/api/invites/verify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: bootstrap.address, timestamp, signature }),
        signal: abort.signal,
      })
      if (res.status === 404) return (cached = [])
      if (!res.ok) return null
      const { links } = (await res.json()) as { links?: unknown }
      if (!Array.isArray(links)) return null
      return (cached = links
        .filter(
          (l): l is InviteLinkInfo =>
            typeof l === "object" && l !== null && typeof (l as InviteLinkInfo).url === "string",
        )
        .map((l) => ({ ...l, tagUrl: typeof l.tagUrl === "string" ? l.tagUrl : null })))
    } catch {
      return null
    } finally {
      clearTimeout(timer)
      if (!cached) pending = null
    }
  })()
  return pending
}

/** Link form shown to the user (the copy still uses the full URL). */
export function displayInviteUrl(url: string): string {
  return url.replace(/^https?:\/\//, "")
}

/** The X post the campaign's "Share on X" prefills, for the same link. */
export function campaignSharePostText(url: string): string {
  return CAMPAIGN_SHARE_POST_PREFIX + displayInviteUrl(url)
}

export function openXCompose(url: string): void {
  const text = campaignSharePostText(url)
  window.open(`https://x.com/intent/post?text=${encodeURIComponent(text)}`, "_blank", "noopener")
}

export type InviteUrlState =
  /** Still asking; controls stay disabled — a made-up link would credit nobody. */
  | { state: "loading"; url: "" }
  | { state: "ready"; url: string }
  /** No campaign account behind this key (or no campaign configured): nothing to share. */
  | { state: "none"; url: "" }

const RETRY_MS = 4000

const fromCache = (): InviteUrlState => {
  if (!cached) return { state: "loading", url: "" }
  const link = cached.find((l) => l.sourceType === GENERAL_INVITE)
  const url = link?.tagUrl ?? link?.url
  return url ? { state: "ready", url } : { state: "none", url: "" }
}

/** The general-invite share URL (its @tag form once a tag is held); an unreachable campaign is
 * re-asked while mounted. */
export function useInviteUrl(): InviteUrlState {
  const [value, setValue] = useState<InviteUrlState>(() =>
    getConfig().campaignUrl ? fromCache() : { state: "none", url: "" },
  )
  useEffect(() => {
    if (value.state !== "loading") return
    let cancelled = false
    let timer: number | undefined
    const attempt = () => {
      void fetchInviteLinks().then((links) => {
        if (cancelled) return
        if (links) setValue(fromCache())
        else timer = window.setTimeout(attempt, RETRY_MS)
      })
    }
    attempt()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [value.state])
  return value
}
