import { memoryStore } from "@obsidion/front-core"
import type { Hex } from "viem"
import { ADDRESS_RE } from "../PastUserAddressInput/PastUserAddressInput"
import { lookupPastUser } from "../pastUserProver"

const LOOKUP_DEBOUNCE_MS = 350

export type Lookup = { address: string; kind: "loading" | "found" | "not-found" | "error" }

/**
 * The past-user lookup's flow: `typed` checks an address against the list `LOOKUP_DEBOUNCE_MS`
 * after it settles. A newer address, a retry or the modal leaving drops an older lookup.
 */
export function openPastUserLookup(live: () => { address: string }, lookup = lookupPastUser) {
  const state = memoryStore<Lookup | null>(null)
  let pending = new AbortController()
  const typed = (address: string) => {
    pending.abort()
    pending = new AbortController()
    if (!ADDRESS_RE.test(address)) return state.set(null)
    state.set({ address, kind: "loading" })
    const { signal } = pending
    const settle = (kind: Lookup["kind"]) => {
      if (!signal.aborted) state.set({ address, kind })
    }
    const timer = setTimeout(() => {
      lookup(address as Hex).then(
        (eligible) => settle(eligible ? "found" : "not-found"),
        () => settle("error"),
      )
    }, LOOKUP_DEBOUNCE_MS)
    signal.addEventListener("abort", () => clearTimeout(timer))
  }
  return {
    state: state.readonly,
    typed,
    retry: () => typed(live().address),
    start(signal: AbortSignal) {
      typed(live().address)
      signal.addEventListener("abort", () => pending.abort())
    },
  }
}
