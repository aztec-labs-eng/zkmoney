/**
 * Unit test for `ZkMoneyWalletBackend.getDefaultSendOptions`.
 *
 * The backend wallet pays through its own SponsorFPC once
 * setOwnSponsorFPCAddress is called; with no SponsorFPC it fails loud.
 *
 * Mock PXE / node in the style of `get-default-send-options.test.ts`.
 */
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { describe, expect, it } from "vitest"

import { ZkMoneyWalletBackend } from "../../src/wallet/ZkMoneyWalletBackend.js"

function makeBackend(): ZkMoneyWalletBackend {
  return new ZkMoneyWalletBackend({} as never, {} as never, "0xrollup")
}

describe("ZkMoneyWalletBackend.getDefaultSendOptions", () => {
  const from = AztecAddress.fromBigIntUnsafe(0x42n)

  it("throws when no SponsorFPC is set", async () => {
    const wallet = makeBackend()
    await expect(wallet.getDefaultSendOptions(from)).rejects.toThrow(/Sponsor FPC address not set/)
  })
})
