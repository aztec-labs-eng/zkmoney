import { describe, expect, it } from "vitest"
import { privateKeyToAccount } from "viem/accounts"
import type { Hex } from "viem"
import { ELIGIBLE_ADDRESS_CATEGORY_ID, SIGN_MESSAGE } from "../lib/eligibility/constants"
import { EligibilityChecker } from "../lib/eligibility/local-check"
import { buildEligibilityInputs, recoverSignerAddress } from "../lib/eligibility/prover/inputs"
import { eligibilityNullifier } from "../lib/eligibility/prover/nullifier"
import { eligibilityPublicInputs } from "../lib/eligibility/prover/public-inputs"
import { proveEligibility } from "../lib/eligibility/prover/prove"
import { verifyEligibilityProof } from "../lib/eligibility/prover/verify"
import tree from "../lib/eligibility/data/eligible-addresses-tree.json"
import type { EligibleAddressTreeJson } from "../lib/eligibility/tree"

// Private key 0x1111...1111: its address (0x19e7...f2a) is in both sample category lists, so the
// committed sample tree can prove either category for it.
const account = privateKeyToAccount(`0x${"11".repeat(32)}`)
const checker = new EligibilityChecker(tree as EligibleAddressTreeJson)

describe("UltraHonk eligibility proving (sample tree)", () => {
  it("proves and verifies a category 1 claim end to end", async () => {
    const signature = (await account.signMessage({ message: SIGN_MESSAGE })) as Hex
    expect((await recoverSignerAddress(signature)).toLowerCase()).toBe(
      account.address.toLowerCase(),
    )

    const { inputs, merkleRoot } = await buildEligibilityInputs({
      signature,
      category: ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER,
      checker,
    })
    expect(merkleRoot).toBe(checker.root)

    const nullifier = eligibilityNullifier(signature)
    const raw = await proveEligibility(inputs)

    // bb.js public inputs must equal what the server reconstructs, same order and values, with
    // the emitted nullifier last.
    const expected = eligibilityPublicInputs({
      merkleRoot,
      category: ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER,
      nullifier,
    })
    expect(raw.publicInputs.map(BigInt)).toEqual(expected.map(BigInt))
    expect(BigInt(raw.publicInputs.at(-1)!)).toBe(BigInt(nullifier))

    expect(await verifyEligibilityProof(raw.proof, expected)).toBe(true)

    // The same proof must not verify as a category 2 claim.
    const wrong = eligibilityPublicInputs({
      merkleRoot,
      category: ELIGIBLE_ADDRESS_CATEGORY_ID.AZTEC_TOKEN_SALE_PARTICIPANT,
      nullifier,
    })
    expect(await verifyEligibilityProof(raw.proof, wrong)).toBe(false)
  }, 300_000)

  it("refuses to build a witness for an ineligible category", async () => {
    // Hardhat #1 is only in the sale list; category 1 has no leaf for it.
    const hardhat1 = privateKeyToAccount(
      "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
    )
    const signature = (await hardhat1.signMessage({ message: SIGN_MESSAGE })) as Hex
    await expect(
      buildEligibilityInputs({
        signature,
        category: ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER,
        checker,
      }),
    ).rejects.toThrow("not eligible")
  })
})
