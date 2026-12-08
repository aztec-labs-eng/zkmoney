/** `ZkMoneyWallet.getDefaultSendOptions` fails closed with a typed error. */
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { describe, expect, it } from "vitest"

import { ZkMoneyWallet } from "../../src/wallet/ZkMoneyWallet.js"
import { FeeUnavailableError } from "../../src/wallet/FeeUnavailableError.js"

describe("ZkMoneyWallet.getDefaultSendOptions", () => {
  it("throws FeeUnavailableError", async () => {
    const wallet = new ZkMoneyWallet({} as never, {} as never, "0xrollup")
    await expect(
      wallet.getDefaultSendOptions(AztecAddress.fromBigIntUnsafe(0x42n)),
    ).rejects.toBeInstanceOf(FeeUnavailableError)
  })
})
