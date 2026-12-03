import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { computeSiloedPrivateInitializationNullifier } from "@aztec-labs/stdlib/hash"
import { TxHash, TxStatus } from "@aztec-labs/stdlib/tx"
import { describe, expect, it } from "vitest"
import {
  escrowDepositTx,
  keptEscrowRead,
  sharedNoteRead,
} from "../../../../src/services/paylink/escrow/escrowRegistration.js"
import type { RawPaylinkNote } from "../../../../src/services/paylink/escrow/paylinkNoteData.js"

const note = (hash: bigint): RawPaylinkNote => ({
  hash: new Fr(hash),
  sender_hash: Fr.ZERO,
  data: Fr.ZERO,
  refundable_until: Fr.ZERO,
  oidc_key_registry: AztecAddress.ZERO,
  vkey_hash: Fr.ZERO,
  token_address: AztecAddress.ZERO,
})

describe("sharedNoteRead", () => {
  it("shares one simulation between overlapping reads of an escrow, and runs a fresh one after", async () => {
    const wallet = {}
    const answers = [note(1n), note(2n)]
    const settles: ((n: RawPaylinkNote) => void)[] = []
    const read = () => new Promise<RawPaylinkNote>((r) => settles.push(r))
    const first = sharedNoteRead(wallet, "0xescrow", read)
    const second = sharedNoteRead(wallet, "0xescrow", read)
    settles.forEach((settle, i) => settle(answers[i]!))
    const [a, b] = await Promise.all([first, second])
    expect(a.hash).toEqual(new Fr(1n))
    expect(b.hash).toEqual(new Fr(1n))
    const later = sharedNoteRead(wallet, "0xescrow", read)
    settles.at(-1)!(answers[1]!)
    expect((await later).hash).toEqual(new Fr(2n))
  })

  it("reads again after a failed read", async () => {
    const wallet = {}
    const failing = () => Promise.reject(new Error("not synced yet"))
    await expect(sharedNoteRead(wallet, "0xescrow", failing)).rejects.toThrow("not synced yet")
    await expect(sharedNoteRead(wallet, "0xescrow", async () => note(3n))).resolves.toMatchObject({
      hash: new Fr(3n),
    })
  })
})

describe("escrowDepositTx", () => {
  const instance = { address: AztecAddress.fromBigIntUnsafe(42n), initializationHash: new Fr(7n) }
  const fundingTx = TxHash.fromBigInt(9n)

  /** A node whose chain holds the escrow's funding tx while `chain.funded` is true. */
  async function nodeFor(chain: { funded: boolean }) {
    const init = await computeSiloedPrivateInitializationNullifier(
      instance.address,
      instance.initializationHash,
    )
    return {
      findLeavesIndexes: async () => [chain.funded ? { data: 0n, l2BlockNumber: 7 } : undefined],
      getBlock: async () => ({ body: { txEffects: [{ nullifiers: [init], txHash: fundingTx }] } }),
      getTxReceipt: async () => ({
        status: chain.funded ? TxStatus.PROPOSED : TxStatus.PENDING,
      }),
    }
  }

  it("finds no funding tx once a reorg takes it out of its block, and finds it again when mined", async () => {
    const chain = { funded: true }
    const wallet = { node: await nodeFor(chain) } as never
    await expect(escrowDepositTx(wallet, instance)).resolves.toMatchObject({ txHash: fundingTx })

    chain.funded = false
    await expect(escrowDepositTx(wallet, instance)).resolves.toBeUndefined()

    chain.funded = true
    await expect(escrowDepositTx(wallet, instance)).resolves.toMatchObject({ txHash: fundingTx })
  })
})

describe("keptEscrowRead", () => {
  const funded = TxHash.fromBigInt(9n)
  const held = { note: note(1n), fundingTx: funded.toString() }

  it("keeps a read made under the funding tx that is still mined", () => {
    expect(keptEscrowRead(held, funded)).toBe(held)
  })

  it("keeps nothing once a reorg moves the funding to another tx, or leaves none", () => {
    expect(keptEscrowRead(held, TxHash.fromBigInt(10n))).toBeUndefined()
    expect(keptEscrowRead(held, undefined)).toBeUndefined()
  })
})
