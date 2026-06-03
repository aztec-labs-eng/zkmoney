import { describe, it, expect } from "vitest"

import type { IStorageAdapter } from "@obsidion/front-core"

import { RestoreDecisionStore } from "../../../src/backend/wallet-state/RestoreDecisionStore"

/**
 * Minimal in-memory `IStorageAdapter`. Inline (rather than the front-core test
 * helper) because the wallet-mobile vitest run shims `@obsidion/front-core` — a
 * Map-backed fake keeps this test self-contained and adapter-shim-agnostic.
 */
class InMemoryAdapter implements IStorageAdapter {
  private data = new Map<string, string>()
  async getItem(key: string): Promise<string | null> {
    return this.data.get(key) ?? null
  }
  async setItem(key: string, value: string): Promise<void> {
    this.data.set(key, value)
  }
  async removeItem(key: string): Promise<void> {
    this.data.delete(key)
  }
  async clear(): Promise<void> {
    this.data.clear()
  }
}

describe("RestoreDecisionStore", () => {
  it("is undecided until markDecided, then decided", async () => {
    const store = new RestoreDecisionStore(new InMemoryAdapter())

    // Absent flag ⇒ not decided (fresh install ⇒ the R6 backup gate stays blocked).
    expect(await store.isDecided("testnet")).toBe(false)

    await store.markDecided("testnet")
    expect(await store.isDecided("testnet")).toBe(true)
  })

  it("persists the decision across a reload (new instance, same adapter)", async () => {
    const adapter = new InMemoryAdapter()
    await new RestoreDecisionStore(adapter).markDecided("testnet")

    // A fresh instance over the same backing adapter (an app relaunch) still
    // reads the decision — it is persisted, not in-memory-only.
    const reloaded = new RestoreDecisionStore(adapter)
    expect(await reloaded.isDecided("testnet")).toBe(true)
  })

  it("scopes the decision per env — deciding on testnet leaves mainnet undecided", async () => {
    const store = new RestoreDecisionStore(new InMemoryAdapter())

    await store.markDecided("testnet")

    expect(await store.isDecided("testnet")).toBe(true)
    expect(await store.isDecided("mainnet")).toBe(false)
  })
})
