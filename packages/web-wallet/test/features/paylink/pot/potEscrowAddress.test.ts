// @vitest-environment node
/** A DAI pot reads its token from the deployment. One failed read must not hide the pot for the
 *  rest of the session: its signatures, joins and status all key on this address. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { ContractService } from "@obsidion/sdk"
import { paylinkEscrowAddress } from "../../../../src/features/paylink/potRoster"

afterEach(() => ContractService.resetInstance())

describe("paylinkEscrowAddress", () => {
  it("retries a read that failed once the token is readable", async () => {
    const params = {
      paylinkType: "paylinkSplit",
      classId: Fr.random(),
      secret: Fr.random(),
      fallbackKeyHash: Fr.random(),
      members: [1, 2].map((n) => AztecAddress.fromStringUnsafe("0x" + `${n}`.padStart(64, "0"))),
      signerPubkeys: [],
      potThreshold: 2,
      potExpiresAt: 0n,
    } as never
    ContractService.resetInstance()
    await expect(paylinkEscrowAddress("frag-dai-pot", params)).rejects.toThrow()

    vi.spyOn(ContractService, "getInstance").mockReturnValue({
      getContractAddress: async () => AztecAddress.fromStringUnsafe("0x" + "7".padStart(64, "0")),
    } as never)
    const address = await paylinkEscrowAddress("frag-dai-pot", params)
    expect(address.toString()).toMatch(/^0x[0-9a-f]{64}$/)
  })
})
