import { bestEffortSync } from "@obsidion/core/errors"
import { normalizeTag } from "../../utils/normalizeTag"
import type { TabStash } from "../page/page"
import { memoryStore } from "../store/store"

const KEYS = {
  token: "obsidion.name-grant",
  handle: "obsidion.name-grant-handle",
  drawnOffer: "obsidion.drawn-offer",
  chosenTag: "obsidion.tag-chosen",
  tagDraft: "obsidion.tag-draft",
} as const

export interface ChosenTag {
  tag: string
  route: "random" | "paid" | "past_user"
}

export interface SignupStashState {
  grant?: { token: string; handle?: string }
  drawnOffer?: string
  chosenTag?: ChosenTag
  tagDraft: string
}

export function readStash<T = string>(
  stash: Pick<TabStash, "get">,
  key: string,
  parse = (raw: string) => raw as T,
) {
  const raw = bestEffortSync("storage.unavailable", () => stash.get(key), null)
  if (!raw) return undefined
  try {
    return parse(raw)
  } catch {
    return undefined
  }
}

export const readDrawnOffer = (stash: Pick<TabStash, "get">) => readStash(stash, KEYS.drawnOffer)

function claimRouteHandle(pathname: string): string | undefined {
  const route = /^\/claim\/([^/]+)\/?$/.exec(pathname)
  if (!route) return undefined
  try {
    return normalizeTag(decodeURIComponent(route[1])) ?? undefined
  } catch {
    return undefined
  }
}

export function createSignupStash(stash: TabStash) {
  const token = readStash(stash, KEYS.token)
  const state = memoryStore<SignupStashState>({
    grant: token ? { token, handle: readStash(stash, KEYS.handle) } : undefined,
    drawnOffer: readDrawnOffer(stash),
    chosenTag: readStash<ChosenTag>(stash, KEYS.chosenTag, JSON.parse),
    tagDraft: readStash(stash, KEYS.tagDraft) ?? "",
  })
  const put = (key: string, value: string | undefined) =>
    value ? stash.set(key, value) : stash.remove(key)
  const write = (next: Partial<SignupStashState>, keys: [string, string | undefined][]) => {
    state.set({ ...state.get(), ...next })
    bestEffortSync(
      "storage.unavailable",
      () => {
        for (const [key, value] of keys) put(key, value)
      },
      undefined,
    )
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
    stashInbound(url: URL): URL | undefined {
      if (!url.searchParams.has("grant")) return undefined
      const token = url.searchParams.get("grant") || undefined
      const handle = claimRouteHandle(url.pathname)
      if (token && handle) setGrant({ token, handle })
      else if (!token) setGrant(undefined)
      const bare = new URL(url)
      bare.searchParams.delete("grant")
      return bare
    },
    stashDrawnGrant: (handle: string, token: string) => setGrant({ token, handle }),
    grantToken,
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
    clear: () =>
      write(
        { grant: undefined, drawnOffer: undefined, chosenTag: undefined, tagDraft: "" },
        Object.values(KEYS).map((key) => [key, undefined]),
      ),
  }
}

export type SignupStash = ReturnType<typeof createSignupStash>
