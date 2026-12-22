import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { describe, expect, it } from "vitest"

import { ObsidionWalletBackend } from "../../src/obsidion/ObsidionWalletBackend.js"

function makeBackend(): ObsidionWalletBackend {
  return new ObsidionWalletBackend({} as never, {} as never, "0xrollup")
}

describe("ObsidionWalletBackend.getDefaultSendOptions", () => {
  const from = AztecAddress.fromBigIntUnsafe(0x42n)

  it("throws when no SponsorFPC is set", async () => {
    const wallet = makeBackend()
    await expect(wallet.getDefaultSendOptions(from)).rejects.toThrow(/Sponsor FPC address not set/)
  })
})
