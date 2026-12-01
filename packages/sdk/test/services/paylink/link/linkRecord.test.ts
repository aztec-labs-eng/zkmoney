import { describe, expect, it } from "vitest"
import {
  LINK_RECORD_PART_BYTES,
  latestLinkRecord,
  linkRecordPayloads,
  MAX_LINK_RECORD_BYTES,
} from "../../../../src/services/paylink/link/linkRecord.js"
import { MAX_LINK_PAYLOAD_BYTES } from "../../../../src/services/paylink/link/linkLocator.js"
import { CLAIM_FPC_MAX_BATCH_DA_GAS, CLAIM_FPC_MAX_BATCH_L2_GAS } from "@obsidion/core/constants"
import { MAX_SPONSORED_CALLS } from "../../../../src/feePaymentMethod/claimFpc/sponsoredCall.js"
import { claimFpcBatchGas } from "../../../../src/feePaymentMethod/claimFpc/gas/claimFpcBatchGas.js"

const bytesOf = (length: number, salt = 0) =>
  Uint8Array.from({ length }, (_, i) => (i * 7 + salt) % 256)
const at = (payloads: Uint8Array[], blockNumber: number) =>
  payloads.map((bytes) => ({ bytes, blockNumber }))

describe("link records", () => {
  it("splits a record into parts that each fit one log and joins them back", () => {
    for (const length of [
      0,
      LINK_RECORD_PART_BYTES,
      LINK_RECORD_PART_BYTES + 1,
      MAX_LINK_RECORD_BYTES,
    ]) {
      const record = { version: 3, bytes: bytesOf(length) }
      const payloads = linkRecordPayloads(record, 9)
      expect(payloads.every((p) => p.length <= MAX_LINK_PAYLOAD_BYTES)).toBe(true)
      expect(latestLinkRecord(at(payloads, 1))).toEqual(record)
    }
  })

  it("refuses a record over four parts and a version outside a u32", () => {
    expect(() =>
      linkRecordPayloads({ version: 1, bytes: bytesOf(MAX_LINK_RECORD_BYTES + 1) }),
    ).toThrow()
    expect(() => linkRecordPayloads({ version: 0, bytes: bytesOf(1) })).toThrow()
    expect(() => linkRecordPayloads({ version: 2 ** 32, bytes: bytesOf(1) })).toThrow()
  })

  it("keeps the highest version when an older one is announced again later", () => {
    const old = { version: 1, bytes: bytesOf(10, 1) }
    const current = { version: 2, bytes: bytesOf(10, 2) }
    const found = [
      ...at(linkRecordPayloads(old, 1), 5),
      ...at(linkRecordPayloads(current, 2), 6),
      ...at(linkRecordPayloads(old, 1), 9),
    ]
    expect(latestLinkRecord(found)).toEqual(current)
  })

  it("skips a version with a part missing and never mixes parts of two publishes", () => {
    const whole = { version: 1, bytes: bytesOf(10) }
    const torn = linkRecordPayloads(
      { version: 2, bytes: bytesOf(LINK_RECORD_PART_BYTES + 5, 3) },
      7,
    )
    const rival = linkRecordPayloads(
      { version: 2, bytes: bytesOf(LINK_RECORD_PART_BYTES + 5, 4) },
      8,
    )
    const found = [
      ...at(linkRecordPayloads(whole, 1), 1),
      ...at([torn[0]!], 2),
      ...at([rival[1]!], 2),
    ]
    expect(latestLinkRecord(found)).toEqual(whole)
  })

  it("takes the later publish of a tied version", () => {
    const first = { version: 4, bytes: bytesOf(10, 5) }
    const second = { version: 4, bytes: bytesOf(10, 6) }
    const found = [...at(linkRecordPayloads(second, 2), 8), ...at(linkRecordPayloads(first, 1), 7)]
    expect(latestLinkRecord(found)).toEqual(second)
  })

  it("finds nothing among payloads that hold no record", () => {
    expect(latestLinkRecord([])).toBeUndefined()
    expect(latestLinkRecord(at([bytesOf(3), new Uint8Array(10)], 1))).toBeUndefined()
  })

  it("publishes the largest record in the sponsored tx that also subscribes, within its gas caps", () => {
    const parts = linkRecordPayloads({ version: 1, bytes: bytesOf(MAX_LINK_RECORD_BYTES) })
    expect(parts.length).toBeLessThanOrEqual(MAX_SPONSORED_CALLS)
    // A first publish subscribes in the same tx: the registered rail's gate is the entrypoint's own
    // call, priced on top of the batched announces.
    const gas = claimFpcBatchGas([
      { name: "registration" },
      ...parts.map(() => ({ name: "announce" })),
    ])
    expect(gas.daGas).toBeLessThanOrEqual(CLAIM_FPC_MAX_BATCH_DA_GAS)
    expect(gas.l2Gas).toBeLessThanOrEqual(CLAIM_FPC_MAX_BATCH_L2_GAS)
  })
})
