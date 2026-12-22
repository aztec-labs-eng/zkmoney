import { describe, expect, it } from "vitest"

import { InMemoryPendingTxStore } from "../../src/obsidion/pending/index.js"
import { ObsidionAlphaTestWallet } from "../../src/obsidion/ObsidionAlphaTestWallet.js"

describe("ObsidionWallet — pendingTxStore DI", () => {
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
