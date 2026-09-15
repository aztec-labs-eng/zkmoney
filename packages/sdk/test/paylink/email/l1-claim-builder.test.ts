import { describe, expect, it } from "vitest"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { DEFAULT_CONTRACTS, PROOF_FIELD_COUNT, VKEY_FIELD_COUNT } from "@obsidion/core/constants"
import { paylinkL1ClaimArgs } from "../../../src/services/paylink/paylinkL1Claim.js"

const recipient = EthAddress.fromString("0x2222222222222222222222222222222222222222")
const proof = () => ({
  vkey: Array(VKEY_FIELD_COUNT).fill("0x01"),
  proof: Array(PROOF_FIELD_COUNT).fill("0x02"),
  public_inputs: [recipient.toField(), ...[1, 2, 3, 4, 5, 6].map((n) => new Fr(n))].map(String),
})
const tips = { processorTip: 1n, proverTip: 0n }

describe("paylink L1 claim arguments", () => {
  it("preserves the direct ABI", async () => {
    expect(await paylinkL1ClaimArgs(DEFAULT_CONTRACTS.paylinkDirect, recipient, tips)).toEqual([
      recipient,
      1n,
      0n,
    ])
  })

  it("binds the email proof to the destination and preserves ABI field order", async () => {
    const args = await paylinkL1ClaimArgs(DEFAULT_CONTRACTS.paylinkEmail, recipient, tips, proof())
    expect(args.slice(2, 8)).toEqual([1, 2, 3, 4, 5, 6].map((n) => new Fr(n)))
    expect(args.slice(8)).toEqual([recipient, 1n, 0n])
    expect(args[0]).toHaveLength(VKEY_FIELD_COUNT)
    expect(args[1]).toHaveLength(PROOF_FIELD_COUNT)
  })

  it("rejects another destination before building a call", async () => {
    const wrong = proof()
    wrong.public_inputs[0] = new Fr(1).toString()
    await expect(
      paylinkL1ClaimArgs(DEFAULT_CONTRACTS.paylinkEmail, recipient, tips, wrong),
    ).rejects.toThrow(/destination/)
  })

  it("rejects missing and malformed email proofs", async () => {
    await expect(
      paylinkL1ClaimArgs(DEFAULT_CONTRACTS.paylinkEmail, recipient, tips),
    ).rejects.toThrow(/zkProof/)
    await expect(
      paylinkL1ClaimArgs(DEFAULT_CONTRACTS.paylinkEmail, recipient, tips, {
        ...proof(),
        proof: [],
      }),
    ).rejects.toThrow(/proof must/)
  })

  it("rejects zero destinations and unsupported flavors", async () => {
    await expect(
      paylinkL1ClaimArgs(DEFAULT_CONTRACTS.paylinkDirect, EthAddress.ZERO, tips),
    ).rejects.toThrow(/recipient/)
    await expect(paylinkL1ClaimArgs("unknown", recipient, tips)).rejects.toThrow(/supports/)
  })
})
