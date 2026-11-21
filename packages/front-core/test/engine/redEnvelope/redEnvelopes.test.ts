import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { base64UrlToBytes } from "@obsidion/sdk"
import { openDatabase } from "../../../src/engine/store/database"
import {
  createRedEnvelopes,
  redEnvelopeRecord,
  redEnvelopeRows,
  type RedEnvelopeRecord,
} from "../../../src/engine/redEnvelope/redEnvelopes"
import { memoryBackend, type MemoryBackend } from "../../../src/engine/store/memoryBackend"
import type { OperationRecord } from "../../../src/engine/operations/operationTransition"
import { loadRecords, type RecordSet } from "../../../src/engine/store/persistentStore"

const NS = "obsidion.ns."
const SEED = Uint8Array.from({ length: 16 }, (_, i) => i + 1)
const ENVELOPE = AztecAddress.fromBigIntUnsafe(0xabcdefn)
const TERMS = { total: 888n * 10n ** 16n, shares: 8 }

const created = (seed?: Uint8Array) => ({
  link: { secret: new Fr(5n), classId: new Fr(0xc1a55n), chainId: 31337, rollupVersion: 7, seed },
  envelope: ENVELOPE,
  shortFragment: "fragment",
})

function open(backend: MemoryBackend) {
  return createRedEnvelopes({ db: openDatabase(backend).scoped(NS) })
}

describe("createRedEnvelopes", () => {
  it("keeps an envelope's seed and terms across a reopen, and never its secret", async () => {
    const backend = memoryBackend()
    const envelopes = open(backend)
    await envelopes.ready
    const record = redEnvelopeRecord(created(SEED), TERMS, 1_000, "op-1")
    await envelopes.put(record)

    const reopened = open(backend)
    await reopened.ready
    const [saved] = await loadRecords(reopened.view)
    expect(saved).toEqual(record)
    expect(saved).toMatchObject({ total: "8880000000000000000", shares: 8, operationId: "op-1" })
    expect(base64UrlToBytes(saved!.seed)).toEqual(SEED)
    expect([...backend.entries.values()].some((raw) => raw.includes(new Fr(5n).toString()))).toBe(
      false,
    )
  })

  it("keeps one record per envelope", async () => {
    const envelopes = open(memoryBackend())
    await envelopes.ready
    await envelopes.put(redEnvelopeRecord(created(SEED), TERMS, 1_000))
    await envelopes.put(redEnvelopeRecord(created(SEED), TERMS, 2_000))
    expect((await loadRecords(envelopes.view)).map((r) => r.createdAt)).toEqual([2_000])
  })

  it("refuses a link that carries no seed", () => {
    expect(() => redEnvelopeRecord(created(), TERMS, 1_000)).toThrow(
      expect.objectContaining({ code: "invariant" }),
    )
  })
})

describe("redEnvelopeRows", () => {
  const CURRENT = new Fr(0xc1a55n).toString()
  const record = (envelope: string, createdAt: number, extra: Partial<RedEnvelopeRecord> = {}) => ({
    envelope,
    seed: "c2VlZA",
    classId: CURRENT,
    chainId: 31337,
    rollupVersion: 7,
    total: "100",
    shares: 4,
    createdAt,
    ...extra,
  })
  const set = <T>(records: T[]): RecordSet<T> => ({ records, loaded: true, failed: false })
  const op = (operationId: string, state: OperationRecord["state"]) =>
    ({
      operationId,
      flow: "red-envelope-open",
      summary: "",
      state,
      startedAt: 0,
    } as OperationRecord)

  it("lists the newest envelope first, and marks an envelope of another class", () => {
    const rows = redEnvelopeRows(
      set([record("0xa", 1_000), record("0xb", 2_000, { classId: new Fr(0x01dn).toString() })]),
      set([]),
      CURRENT.toUpperCase(),
    )
    expect(rows.map((r) => [r.record.envelope, r.current])).toEqual([
      ["0xb", false],
      ["0xa", true],
    ])
  })

  it("marks an envelope still opening, and leaves off one whose opening failed", () => {
    const rows = redEnvelopeRows(
      set([
        record("0xa", 1_000, { operationId: "sent" }),
        record("0xb", 2_000, { operationId: "failed" }),
        record("0xc", 3_000, { operationId: "settled" }),
        record("0xd", 4_000, { operationId: "local" }),
      ]),
      set([
        op("sent", "sent"),
        op("failed", "failed"),
        op("settled", "settled"),
        op("local", "local"),
      ]),
      CURRENT,
    )
    expect(rows.map((r) => [r.record.envelope, r.opening])).toEqual([
      ["0xd", true],
      ["0xc", false],
      ["0xa", true],
    ])
  })
})
