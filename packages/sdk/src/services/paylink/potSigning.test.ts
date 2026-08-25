import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import {
  buildDistributeSignatures,
  computePotApprovalMessage,
  decodePotPubkey,
  decodePotSignature,
  derivePotSigningKey,
  derivePotSigningPubkey,
  encodePotPubkey,
  encodePotSignature,
  padSplitSignerPubkeys,
  signPotProposal,
  verifyPotSignature,
} from "./potSigning.js"
import { computeSplitProposalHash } from "./processors/SplitPaylinkProcessor.js"

// pnpm test src/services/paylink/potSigning.test.ts

const CHAIN = { chainId: new Fr(31337n), version: new Fr(1n) }

describe("potSigning", () => {
  it("derives a stable per-account key and pubkey from the master secret", async () => {
    const master = Fr.random()
    expect(derivePotSigningKey(master).equals(derivePotSigningKey(master))).toBe(true)
    expect(derivePotSigningKey(master).equals(derivePotSigningKey(Fr.random()))).toBe(false)
    const pk = await derivePotSigningPubkey(master)
    expect(decodePotPubkey(encodePotPubkey(pk)).equals(pk)).toBe(true)
    expect(encodePotPubkey(pk)).toMatch(/^0x[0-9a-f]{128}$/)
  })

  it("mirrors the noir pot-approval message: Poseidon2([4814, pot, chain, version, proposal])", async () => {
    const pot = await AztecAddress.random()
    const amounts = [100n, 400n]
    const proposalHash = computeSplitProposalHash(amounts)
    const msg = computePotApprovalMessage({ potAddress: pot, ...CHAIN, proposalHash })
    const expected = poseidon2Hash([
      4814n,
      pot.toBigInt(),
      31337n,
      1n,
      Fr.fromString(proposalHash).toBigInt(),
    ])
    expect(msg.toBigInt()).toBe(expected)
  })

  it("signs and verifies a proposal; wrong pot, chain, amounts, or key fail", async () => {
    const master = Fr.random()
    const pubkey = await derivePotSigningPubkey(master)
    const potAddress = await AztecAddress.random()
    const amounts = [250000n, 250000n]
    const { signature, proposalHash } = await signPotProposal({
      masterSecret: master,
      potAddress,
      ...CHAIN,
      amounts,
    })
    expect(proposalHash).toBe(computeSplitProposalHash(amounts))
    expect(signature).toMatch(/^0x[0-9a-f]{128}$/)
    const ok = (over: Partial<Parameters<typeof verifyPotSignature>[0]>) =>
      verifyPotSignature({ pubkey, potAddress, ...CHAIN, amounts, signature, ...over })
    expect(await ok({})).toBe(true)
    expect(await ok({ pubkey: encodePotPubkey(pubkey) })).toBe(true)
    expect(await ok({ potAddress: await AztecAddress.random() })).toBe(false)
    expect(await ok({ chainId: new Fr(1n) })).toBe(false)
    expect(await ok({ version: new Fr(2n) })).toBe(false)
    expect(await ok({ amounts: [250001n, 249999n] })).toBe(false)
    expect(await ok({ pubkey: await derivePotSigningPubkey(Fr.random()) })).toBe(false)
    expect(await ok({ signature: "0xzz" })).toBe(false)
  })

  it("round-trips the signature encoding and lays limbs into the distribute calldata", async () => {
    const master = Fr.random()
    const { signature } = await signPotProposal({
      masterSecret: master,
      potAddress: await AztecAddress.random(),
      ...CHAIN,
      amounts: [1n, 2n],
    })
    const decoded = decodePotSignature(signature)
    expect(encodePotSignature(decoded)).toBe(signature)
    const rows = buildDistributeSignatures(3, [{ memberIndex: 1, signature }])
    expect(rows).toHaveLength(10)
    expect(rows[0]!.every((f) => f.isZero())).toBe(true)
    expect(rows[1]).toEqual([...decoded.toLimbFields()])
    expect(rows[2]!.every((f) => f.isZero())).toBe(true)
    expect(() => buildDistributeSignatures(3, [{ memberIndex: 3, signature }])).toThrow(
      /outside the roster/,
    )
    expect(() => decodePotSignature("0x1234")).toThrow(/malformed/)
  })

  it("pads signer pubkeys to the 10-wide coordinate arrays", async () => {
    const pks = await Promise.all([Fr.random(), Fr.random()].map(derivePotSigningPubkey))
    const { x, y } = padSplitSignerPubkeys(pks)
    expect(x).toHaveLength(10)
    expect(y).toHaveLength(10)
    expect(x[1]!.equals(pks[1]!.x) && y[1]!.equals(pks[1]!.y)).toBe(true)
    expect(x[2]!.isZero() && y[9]!.isZero()).toBe(true)
  })
})
