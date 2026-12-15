/** Construction-time DI for `ObsidionWallet`'s `pendingTxStore`. */
import { describe, expect, it } from "vitest"

import { InMemoryPendingTxStore } from "../../src/obsidion/pending/index.js"
import { ObsidionAlphaTestWallet } from "../../src/obsidion/ObsidionAlphaTestWallet.js"

describe("ObsidionWallet — pendingTxStore DI", () => {
  // The test must hit the FACTORY path (not the constructor): a factory that drops `walletOpts`
  // leaves test-mode wallets on a local in-memory store that `TxLifecycleService` never observes,
  // and a constructor-only test would not notice.
  it("ObsidionAlphaTestWallet.createWithPXE forwards walletOpts (pendingTxStore)", async () => {
    const injected = new InMemoryPendingTxStore()
    const wallet = await ObsidionAlphaTestWallet.createWithPXE(
      {} as never,
      {} as never,
      "0xrollup",
      {
        pendingTxStore: injected,
      },
    )
    expect(wallet.pendingTxStore).toBe(injected)
  })
})
