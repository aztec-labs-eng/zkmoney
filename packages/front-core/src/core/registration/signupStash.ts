import { bestEffortSync } from "@obsidion/core/errors"
import { memoryStore } from "../../engine/store"
import { normalizeTag } from "../../utils/normalizeTag"

const KEYS = {
  token: "obsidion.name-grant",
  handle: "obsidion.name-grant-handle",
  drawnOffer: "obsidion.drawn-offer",
  chosenTag: "obsidion.tag-chosen",
  tagDraft: "obsidion.tag-draft",
} as const

/** The keys the signup keeps in its tab's stash. */
export type SignupStashKey = (typeof KEYS)[keyof typeof KEYS]

/** What one tab keeps across its own reloads, under the keys it allows. */
export interface TabStash<K extends string = SignupStashKey> {
  get: (key: K) => string | null
  set: (key: K, value: string) => void
  remove: (key: K) => void
}

/** The tag settled on before the passkey: a kept draw, a paid pick, or a past user's free one. */
export interface ChosenTag {
  tag: string
  route: "random" | "paid" | "past_user"
}

/**
 * This tab's signup before its passkey: the name grant a claim spends, the drawn tag waiting at
 * Home, the tag settled on, and the own tag typed so far.
 */
export interface SignupStashState {
  grant?: { token: string; handle?: string }
  drawnOffer?: string
  chosenTag?: ChosenTag
  tagDraft: string
}

/** A tab key's value, parsed; undefined when absent or unreadable. */
export function readStash<K extends string, T = string>(
  stash: Pick<TabStash<K>, "get">,
  key: NoInfer<K>,
  parse: (raw: string) => T = (raw) => raw as T,
) {
  try {
    const raw = stash.get(key)
    return raw ? parse(raw) : undefined
  } catch {
    return undefined
  }
}

/** The drawn tag a reload resumes, read before the page opens. */
export const readDrawnOffer = (stash: Pick<TabStash, "get">) => readStash(stash, KEYS.drawnOffer)

/** The tag a claim route names, if the path is one. */
function claimRouteHandle(pathname: string): string | undefined {
  const route = /^\/claim\/([^/]+)\/?$/.exec(pathname)
  if (!route) return undefined
  try {
    return normalizeTag(decodeURIComponent(route[1])) ?? undefined
  } catch {
    return undefined
  }
}

/**
 * The page's signup values, kept for the tab so a reload resumes them. A tab whose storage refuses
 * keeps them for this page only.
 */
export function createSignupStash(stash: TabStash) {
  const token = readStash(stash, KEYS.token)
  const state = memoryStore<SignupStashState>({
    grant: token ? { token, handle: readStash(stash, KEYS.handle) } : undefined,
    drawnOffer: readDrawnOffer(stash),
    chosenTag: readStash(stash, KEYS.chosenTag, (raw): ChosenTag => JSON.parse(raw)),
    tagDraft: readStash(stash, KEYS.tagDraft) ?? "",
  })
  const put = (key: SignupStashKey, value: string | undefined) =>
    value ? stash.set(key, value) : stash.remove(key)
  const write = (next: Partial<SignupStashState>, keys: [SignupStashKey, string | undefined][]) => {
    state.set({ ...state.get(), ...next })
    // Without tab storage the page keeps the values.
    bestEffortSync(() => {
      for (const [key, value] of keys) put(key, value)
    }, undefined)
  }
  const setGrant = (grant?: { token: string; handle?: string }) =>
    write({ grant }, [
      [KEYS.token, grant?.token],
      [KEYS.handle, grant?.handle],
    ])
  const grantToken = (handle?: string): string | undefined => {
    const { grant } = state.get()
    if (grant && !grant.handle) {
      setGrant(undefined)
      return undefined
    }
    return grant && (!handle || grant.handle === handle) ? grant.token : undefined
  }
  return {
    state: state.readonly,
    /**
     * Retains an inbound grant for its claim route. Returns the URL with the bearer token taken
     * out, for the caller to show in its place, or undefined when the URL carries none.
     */
    stashInbound(inbound: URL): URL | undefined {
      if (!inbound.searchParams.has("grant")) return undefined
      const token = inbound.searchParams.get("grant") || undefined
      const handle = claimRouteHandle(inbound.pathname)
      if (token && handle) setGrant({ token, handle })
      else if (!token) setGrant(undefined)
      const url = new URL(inbound)
      url.searchParams.delete("grant")
      return url
    },
    /** The grant behind a tag the claim server drew; the claim spends it like a link's. */
    stashDrawnGrant: (handle: string, token: string) => setGrant({ token, handle }),
    grantToken,
    /**
     * The grant the page at `url` runs on: its claim route's, or a bound-grant sign-in's. A grant
     * that another link left in this tab belongs to another flow.
     */
    pageGrantToken(url: URL): string | undefined {
      const bound = /^\/enter\/?$/.test(url.pathname) && url.searchParams.get("bound") === "1"
      const handle = bound
        ? normalizeTag(url.searchParams.get("handle") ?? "") ?? undefined
        : claimRouteHandle(url.pathname)
      return handle ? grantToken(handle) : undefined
    },
    scopeGrant(handle: string, token: string): void {
      if (grantToken(handle) === token) setGrant({ token, handle })
    },
    clearGrant(handle?: string, token?: string): void {
      if (handle && !grantToken(handle)) return
      if (token && grantToken(handle) !== token) return
      setGrant(undefined)
    },
    setDrawnOffer: (tag?: string) => write({ drawnOffer: tag }, [[KEYS.drawnOffer, tag]]),
    setChosenTag: (chosenTag?: ChosenTag) =>
      write({ chosenTag }, [[KEYS.chosenTag, chosenTag && JSON.stringify(chosenTag)]]),
    setTagDraft: (tagDraft: string) => write({ tagDraft }, [[KEYS.tagDraft, tagDraft]]),
  }
}

export type SignupStash = ReturnType<typeof createSignupStash>
