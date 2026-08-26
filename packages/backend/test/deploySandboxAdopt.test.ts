import { describe, expect, it } from "vitest"
import { extractSharedAddresses } from "../scripts/sharedAddresses.js"

const addr = (n: number) => "0x" + n.toString(16).padStart(40, "0")

const SHARED = {
  token: addr(1),
  registry: addr(2),
  accountFactory: addr(3),
  paymaster: addr(4),
  sipaFactory: addr(5),
  depositFeeStore: addr(6),
  resolverProofVerifier: addr(7),
  nitroValidator: addr(8),
  zkTranscriptLib: addr(9),
}

const manifest = (shared: Record<string, unknown>) => ({ schemaVersion: "2", shared })

describe("extractSharedAddresses", () => {
  it("reads the full shared set from a v4 band manifest", () => {
    const out = extractSharedAddresses(manifest(SHARED))
    expect(out).toEqual(SHARED)
  })

  it("treats zkTranscriptLib as optional (undefined when zero/absent)", () => {
    const zero = extractSharedAddresses(manifest({ ...SHARED, zkTranscriptLib: "0x" + "0".repeat(40) }))
    expect(zero.zkTranscriptLib).toBeUndefined()
    const absent = extractSharedAddresses(manifest({ ...SHARED, zkTranscriptLib: undefined }))
    expect(absent.zkTranscriptLib).toBeUndefined()
    // The required fields still come through.
    expect(absent.token).toBe(SHARED.token)
  })

  it("reads the registry from a v3 manifest's accountRegistry key", () => {
    const { registry, ...rest } = SHARED
    const out = extractSharedAddresses({ schemaVersion: "3", shared: { ...rest, accountRegistry: registry } })
    expect(out.registry).toBe(registry)
  })

  it("fails loudly on a missing shared field (never a silent fresh deploy)", () => {
    const { registry: _drop, ...missing } = SHARED
    expect(() => extractSharedAddresses(manifest(missing))).toThrow(/shared\.registry is missing/)
  })

  it("rejects the zero address for a required shared field", () => {
    expect(() =>
      extractSharedAddresses(manifest({ ...SHARED, token: "0x" + "0".repeat(40) })),
    ).toThrow(/shared\.token is missing or not a non-zero L1 address/)
  })

  it("rejects a malformed address in the source manifest", () => {
    expect(() => extractSharedAddresses(manifest({ ...SHARED, sipaFactory: "0xnothex" }))).toThrow(
      /shared\.sipaFactory/,
    )
  })

  it("fails when there is no shared block at all", () => {
    expect(() => extractSharedAddresses({ schemaVersion: "2" })).toThrow(/no `shared` block/)
    expect(() => extractSharedAddresses(null)).toThrow(/no `shared` block/)
  })
})

describe("sandbox factory arms", () => {
  it("adopt-shared refuses a missing or zero factory rather than creating one", () => {
    // Both bands must share one factory; creating here would silently diverge them, and this
    // arm bypasses the bootstrap's creation leg so there is nothing to repair it.
    expect(() =>
      extractSharedAddresses(manifest({ ...SHARED, accountFactory: `0x${"0".repeat(40)}` })),
    ).toThrow(/accountFactory/)
    const { accountFactory: _dropped, ...withoutFactory } = SHARED
    expect(() => extractSharedAddresses(manifest(withoutFactory))).toThrow(/accountFactory/)
  })
})
