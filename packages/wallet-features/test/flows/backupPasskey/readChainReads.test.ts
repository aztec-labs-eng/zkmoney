// @vitest-environment node
/** The entry's chain reads, which need the session's keys. */
import type { ContractService, ZkMoneyWallet } from "@zkmoney/sdk"
import { describe, expect, it, vi } from "vitest"
import { fixed, type KeyedSession } from "@zkmoney/front-core/headless"
import { readChainReads } from "../../../src/flows/backupPasskey/backupPasskeyFacts"

describe("readChainReads", () => {
  it("refuses to read while the session holds no keys, and reads nothing off the wallet", async () => {
    const auth = { sessionKeys: async () => undefined } as unknown as KeyedSession["auth"]
    const wallet = { createZkMoneyAccount: vi.fn() } as unknown as ZkMoneyWallet
    await expect(
      readChainReads(
        {
          auth,
          page: {} as Parameters<typeof readChainReads>[0]["page"],
          wallet: fixed("wallet", wallet),
          contractService: fixed("contractService", {} as ContractService),
        },
        { wallet, contractService: {} as ContractService },
      ),
    ).rejects.toThrow("locked")
    expect(wallet.createZkMoneyAccount).not.toHaveBeenCalled()
  })
})
