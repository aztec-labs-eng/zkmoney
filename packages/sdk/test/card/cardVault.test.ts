import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { describe, expect, it } from "vitest"
import {
  CARD_NEVER,
  decodeCardNote,
  capsPeriodsAt,
  controlAt,
  decodeCapsNote,
  decodeControlNote,
  decodePurseNote,
  decodeTxnNote,
  makeCardVaultSpendMetadataResolver,
  type CardVault,
} from "../../src/card/cardVault.js"

const fields = (...values: bigint[]) => values.map((v) => new Fr(v))

describe("Vault note layouts", () => {
  it("reads a ControlNote and a PurseNote in the packed order of notes.nr", () => {
    // Fails if a field moves in `notes.nr` and the wallet reads the controller or the exit from the wrong slot.
    const c = decodeControlNote(fields(10n, 11n, 12n, 20n, 21n, 22n))
    expect(c.controller.toField().toBigInt()).toBe(10n)
    expect(c.controllerNext.toField().toBigInt()).toBe(11n)
    expect(c.controllerAt).toBe(12n)
    expect([c.cosigner.toBigInt(), c.cosignerNext.toBigInt(), c.cosignerAt]).toEqual([
      20n,
      21n,
      22n,
    ])
    expect(decodePurseNote(fields(50n, 60n, 70n))).toEqual({
      credit: 50n,
      exitAmount: 60n,
      exitAt: 70n,
    })
  })

  it("reads the caps, card and transaction notes", () => {
    expect(decodeCapsNote(fields(1n, 2n, 3n, CARD_NEVER))).toEqual({
      txnCap: 1n,
      dayCap: 2n,
      from: 3n,
      until: CARD_NEVER,
    })
    expect(decodeCardNote(fields(1n, 2n, CARD_NEVER))).toEqual({
      cardHash: new Fr(1n),
      activeFrom: 2n,
      activeUntil: CARD_NEVER,
    })
    expect(decodeTxnNote(fields(1n, 3n, 4n, 5n, 6n, 7n, 8n, 9n))).toMatchObject({
      seq: 3n,
      authTime: 4n,
      debitTotal: 5n,
      creditTotal: 6n,
      clawback: 7n,
      settled: 8n,
      dayCounted: 9n,
    })
  })

  it("fails on a note with too few fields", () => {
    expect(() => decodeControlNote(fields(1n, 2n))).toThrow()
  })
})

describe("delayed values", () => {
  const control = decodeControlNote(fields(1n, 2n, 100n, 20n, 21n, 100n))

  it("applies a next controller and co-signer only once its time has passed", () => {
    // Fails if a pending controller is taken as in force too early.
    expect(controlAt(control, 99n).controller.toField().toBigInt()).toBe(1n)
    expect(controlAt(control, 100n).controller.toField().toBigInt()).toBe(2n)
    expect(controlAt(control, 99n).cosigner.toBigInt()).toBe(20n)
    expect(controlAt(control, 100n).cosigner.toBigInt()).toBe(21n)
  })

  it("finds the caps period in force and the one that waits", () => {
    const periods = [
      { txnCap: 1n, dayCap: 2n, from: 0n, until: 100n },
      { txnCap: 3n, dayCap: 4n, from: 100n, until: CARD_NEVER },
    ]
    expect(capsPeriodsAt(periods, 50n).inForce?.txnCap).toBe(1n)
    expect(capsPeriodsAt(periods, 50n).pending?.txnCap).toBe(3n)
    expect(capsPeriodsAt(periods, 100n).inForce?.txnCap).toBe(3n)
    expect(capsPeriodsAt(periods, 100n).pending).toBeUndefined()
  })
})

describe("spend metadata of the Vault", () => {
  it("refuses a note that another owner holds", async () => {
    // Fails if the resolver would sign for a note that is not the Vault's.
    const vault = { address: new AztecAddress(new Fr(5n)) } as unknown as CardVault
    const resolve = makeCardVaultSpendMetadataResolver(vault)
    await expect(
      resolve({
        owner: new AztecAddress(new Fr(6n)),
        creationTxHash: TxHash.random(),
      } as never),
    ).rejects.toThrow()
  })
})
