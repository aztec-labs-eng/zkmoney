// @vitest-environment node
import { createPace } from "@obsidion/core/cadence"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  packPaylinkData,
  type DepositMeta,
  type EscrowRead,
  type RawPaylinkNote,
} from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { escrowReads } from "../../../src/engine/paylinks/escrowReads"
import { queries } from "../../../src/engine/runtime/query"
import { memoryStore } from "../../../src/engine/store/store"
import { fakeClock } from "../taskTable"

fakeClock()

const UNTIL = 2_000_000_000
const NOTE: RawPaylinkNote = {
  hash: new Fr(1n),
  sender_hash: Fr.ZERO,
  data: packPaylinkData(5n, 0n, BigInt(UNTIL)),
  refundable_until: Fr.ZERO,
  oidc_key_registry: AztecAddress.ZERO,
  vkey_hash: Fr.ZERO,
  token_address: AztecAddress.ZERO,
}
const DEPOSIT: DepositMeta = { from: "0xcreator", meta: [], memo: "lunch" }
const NOT_SYNCED = new Error("note not synced yet")

/** The escrow as this PXE sees it, and what each read was handed. */
function escrow() {
  const sees = { note: true }
  const handed: (EscrowRead | undefined)[] = []
  const reads = escrowReads(
    queries({ pace: createPace(), visible: memoryStore(true).readonly, now: Date.now }),
    async (_fragment, held) => {
      handed.push(held)
      if (!sees.note) throw NOT_SYNCED
      return { note: NOTE, deposit: DEPOSIT, fundingTx: "0xfund" }
    },
  )
  return { sees, handed, reads, entry: reads("frag") }
}

describe("escrowReads", () => {
  it("reads again on every read, handing it what the last read found", async () => {
    const { handed, entry } = escrow()
    const viewed = await entry.read()
    await entry.read()
    expect(handed).toEqual([undefined, viewed])
  })

  it("reads again after a failed read, still handing it the last good read", async () => {
    const { sees, handed, entry } = escrow()
    const viewed = await entry.read()
    sees.note = false
    await expect(entry.read()).rejects.toBe(NOT_SYNCED)
    sees.note = true
    expect(await entry.read()).toEqual(viewed)
    expect(handed).toEqual([undefined, viewed, viewed])
  })

  it("keeps the fragment, which holds the link's secret, out of the entry's name", () => {
    const { reads, entry } = escrow()
    const fragment = "secret-bearing-fragment"
    expect(reads(fragment).name).not.toContain(fragment)
    expect(reads(fragment)).toBe(reads(fragment))
    expect(reads(fragment)).not.toBe(entry)
  })
})
