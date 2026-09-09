import { describe, expect, it } from "vitest"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { DEFAULT_CONTRACTS, PROOF_FIELD_COUNT, VKEY_FIELD_COUNT } from "@obsidion/core/constants"
import { PaylinkService, type PaylinkParams } from "../../../src/services/PaylinkService.js"
import {
  exitPaylinkWithVoucher,
  type PaylinkExitArgs,
} from "../../../src/services/paylink/paylinkVoucher.js"
import type { ClaimSponsorContext } from "../../../src/services/claimSponsor.js"

const recipient = EthAddress.fromString("0x2222222222222222222222222222222222222222")
const proof = {
  vkey: Array(VKEY_FIELD_COUNT).fill("0x01"),
  proof: Array(PROOF_FIELD_COUNT).fill("0x02"),
  public_inputs: [recipient.toField(), ...[1, 2, 3, 4, 5, 6].map((n) => new Fr(n))].map(String),
}
const params = { paylinkType: DEFAULT_CONTRACTS.paylinkEmail, amount: 100n } as PaylinkParams
// Deliberately provide no wallet/account: invalid inputs must fail before touching either.
const service = new PaylinkService(null as never, null as never, null as never, null as never)
const sponsor = {} as ClaimSponsorContext
const tips = { processorTip: 1n, proverTip: 0n }
const voucher = (overrides: Partial<PaylinkExitArgs>) =>
  exitPaylinkWithVoucher({
    params,
    l1Recipient: recipient,
    ...tips,
    ...overrides,
  } as PaylinkExitArgs)

describe("both public L1 claim APIs reject invalid inputs before submission", () => {
  it("requires an email proof", async () => {
    await expect(
      service.claimSponsoredPaylinkToL1(params, recipient, tips, sponsor),
    ).rejects.toThrow(/zkProof/)
    await expect(voucher({})).rejects.toThrow(/zkProof/)
  })
  it("rejects a proof for a different destination", async () => {
    const zkProof = { ...proof, public_inputs: ["0x01", ...proof.public_inputs.slice(1)] }
    await expect(
      service.claimSponsoredPaylinkToL1(params, recipient, tips, sponsor, { zkProof }),
    ).rejects.toThrow(/destination/)
    await expect(voucher({ zkProof })).rejects.toThrow(/destination/)
  })
  it("rejects tips that consume the escrow and zero destinations", async () => {
    await expect(
      service.claimSponsoredPaylinkToL1(
        params,
        recipient,
        { ...tips, processorTip: params.amount },
        sponsor,
        { zkProof: proof },
      ),
    ).rejects.toThrow(/tips/)
    await expect(voucher({ processorTip: params.amount, zkProof: proof })).rejects.toThrow(/tips/)
    await expect(
      service.claimSponsoredPaylinkToL1(params, EthAddress.ZERO, tips, sponsor, { zkProof: proof }),
    ).rejects.toThrow(/recipient/)
    await expect(voucher({ l1Recipient: EthAddress.ZERO, zkProof: proof })).rejects.toThrow(
      /recipient/,
    )
  })
})
