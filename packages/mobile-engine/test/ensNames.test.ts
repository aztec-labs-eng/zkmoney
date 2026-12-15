import { memoryStore, type EnsNames, type QueryState } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { walletNames } from "../src/app/ensNames"

const ALICE = `0x${"A1".repeat(20)}`
const BOB = `0x${"b2".repeat(20)}`

/** ENS lookups whose names land when a test says, counting who listens to each. */
function lookups() {
  const entries = new Map<string, ReturnType<typeof memoryStore<QueryState<string | null>>>>()
  const listening = new Map<string, number>()
  const entry = (address: string) => {
    let state = entries.get(address)
    if (!state) {
      state = memoryStore<QueryState<string | null>>({ status: "pending", refreshing: true })
      entries.set(address, state)
    }
    return state
  }
  const names: EnsNames = (address) => {
    const state = entry(address)
    return {
      name: "ensName",
      get: () => state.get(),
      subscribe: (listener: () => void) => {
        listening.set(address, (listening.get(address) ?? 0) + 1)
        const off = state.subscribe(listener)
        return () => {
          listening.set(address, listening.get(address)! - 1)
          off()
        }
      },
      read: async () => null,
      refresh: () => {},
    } as unknown as ReturnType<EnsNames>
  }
  const land = (address: string, value: string | null) =>
    entry(address).set({ status: "ready", value, refreshing: false })
  return { names, land, listening }
}

describe("walletNames", () => {
  it("looks names up only while subscribed, adds each as it lands, and follows the list", () => {
    const { names, land, listening } = lookups()
    const wallets = memoryStore<readonly string[]>([ALICE, BOB])
    const named = walletNames(wallets.readonly, names)
    expect(listening.size).toBe(0)

    const off = named.subscribe(() => {})
    expect(named.get()).toEqual({})
    land(ALICE.toLowerCase(), "alice.eth")
    land(BOB, null)
    expect(named.get()).toEqual({ [ALICE.toLowerCase()]: "alice.eth" })

    wallets.set([BOB])
    expect(listening.get(ALICE.toLowerCase())).toBe(0)
    expect(named.get()).toEqual({})

    off()
    expect(listening.get(BOB)).toBe(0)
    expect(named.get()).toEqual({})
  })
})
