import { describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { createWalletSyncSource } from "../../../src/services/token/transferEventSource.js"
import type { ObsidionWallet } from "../../../src/obsidion/ObsidionWallet.js"

describe("createWalletSyncSource", () => {
  it("prepares the token before it reads events, in the lease it reads them in", async () => {
    const calls: string[] = []
    const wallet = {
      atAnchor: vi.fn(async (read: () => Promise<unknown>) => ({
        value: await read(),
        anchorBlock: 7,
      })),
      getPrivateEvents: vi.fn(async () => {
        calls.push("events")
        return []
      }),
    } as unknown as ObsidionWallet
    const source = createWalletSyncSource({
      wallet,
      tokenAddress: (await AztecAddress.random()).toString(),
      accountAddress: (await AztecAddress.random()).toString(),
      readBalances: async () => ({ balances: { token: 5n }, readAt: { token: 9 } }),
      prepareToken: async () => {
        calls.push("prepare")
      },
    })

    await expect(source.readSnapshot(1, 8)).resolves.toEqual({
      events: [],
      balances: { token: 5n },
      readAt: { token: 9 },
      anchorBlock: 7,
    })
    expect(calls).toEqual(["prepare", "events"])
  })

  it("hands the payment's warm-up targets to the wallet when asked", async () => {
    const wallet = { warmContractSyncs: vi.fn(async () => {}) } as unknown as ObsidionWallet
    const targets = [async () => undefined]
    const source = createWalletSyncSource({
      wallet,
      tokenAddress: (await AztecAddress.random()).toString(),
      accountAddress: (await AztecAddress.random()).toString(),
      readBalances: async () => ({ balances: {} }),
      prepareToken: async () => {},
      warmContracts: () => targets,
    })

    source.warm?.()
    expect(wallet.warmContractSyncs).toHaveBeenCalledWith(targets)
  })
})
