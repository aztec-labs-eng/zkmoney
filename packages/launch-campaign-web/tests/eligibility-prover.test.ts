import { describe, expect, it } from "vitest"
import { privateKeyToAccount } from "viem/accounts"
import { hexToBytes, recoverPublicKey, toHex, type Hex } from "viem"
import { ELIGIBLE_ADDRESS_CATEGORY_ID, SIGN_MESSAGE } from "../lib/eligibility/constants"
import { EligibilityChecker } from "../lib/eligibility/local-check"
import { addressToField } from "../lib/eligibility/imt"
import { buildEligibilityInputs, recoverSignerAddress } from "../lib/eligibility/prover/inputs"
import { normalizeSignature } from "../lib/eligibility/prover/signature"
import { eligibilityNullifier } from "../lib/eligibility/prover/nullifier"
import { eligibilityPublicInputs } from "../lib/eligibility/prover/public-inputs"
import { proveEligibility } from "../lib/eligibility/prover/prove"
import { verifyEligibilityProof } from "../lib/eligibility/prover/verify"
import treeJson from "../lib/eligibility/data/eligible-addresses-tree.json"
import { treeLeafBytes, type EligibleAddressTreeJson } from "../lib/eligibility/tree"

// Private key 0x1111...1111: its address (0x19e7...f2a) is in both sample category lists, so the
// committed sample tree can prove either category for it.
const account = privateKeyToAccount(`0x${"11".repeat(32)}`)
const tree = treeJson as EligibleAddressTreeJson
const checker = new EligibilityChecker({ root: tree.root, leaves: treeLeafBytes(tree) })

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

  it("refuses to prove with a signature over a different digest", async () => {
    // The forgery shape: a valid signature by the eligible key over some other 32-byte digest
    // (what any of the address's public on-chain tx signatures looks like). The circuit pins the
    // campaign message digest, so witness generation must fail.
    const digest = `0x${"ab".repeat(32)}` as Hex
    const signature = (await account.sign({ hash: digest })) as Hex
    const pubKey = hexToBytes(await recoverPublicKey({ hash: digest, signature }))
    const path = checker.merklePath(account.address, ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER)!

    await expect(
      proveEligibility({
        merkle_root: path.root,
        category: ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER.toString(),
        address: toHex(addressToField(account.address), { size: 32 }),
        signature: Array.from(hexToBytes(normalizeSignature(signature))),
        pub_key_x: Array.from(pubKey.slice(1, 33)),
        pub_key_y: Array.from(pubKey.slice(33, 65)),
        message_hash: Array.from(hexToBytes(digest)),
        merkle_path: path.siblings,
        merkle_index_bits: path.pathIndices.map((bit) => bit === 1),
      }),
    ).rejects.toThrow(/campaign message/)
  }, 60_000)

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
