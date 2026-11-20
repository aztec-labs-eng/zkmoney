import { describe, expect, it } from "vitest"
import { extractSharedAddresses } from "../scripts/sharedAddresses.js"

const addr = (n: number) => "0x" + n.toString(16).padStart(40, "0")

const ENTRY = {
  portal: addr(0x50),
  token: addr(1),
  nameRegistry: addr(2),
  accountMetadataRegistry: addr(10),
  accountFactory: addr(3),
  paymaster: addr(4),
  depositSIPAFactory: addr(5),
  registrationSIPAFactory: addr(6),
  addPasskeySIPAFactory: addr(12),
  sipaResolver: addr(11),
  resolverProofVerifier: addr(7),
  nitroValidator: addr(8),
  zkTranscriptLib: addr(9),
}

const ADOPTED = {
  token: addr(1),
  registry: addr(2),
  accountMetadataRegistry: addr(10),
  accountFactory: addr(3),
  paymaster: addr(4),
  resolverProofVerifier: addr(7),
  nitroValidator: addr(8),
  zkTranscriptLib: addr(9),
}

const manifest = (...entries: Record<string, unknown>[]) => ({
  schemaVersion: "4",
  deployments: entries,
})

describe("extractSharedAddresses", () => {
  it("reads the shared set from the newest deployment by default", () => {
    const older = { ...ENTRY, portal: addr(0x40), token: addr(0x41) }
    expect(extractSharedAddresses(manifest(older, ENTRY))).toEqual(ADOPTED)
  })

  it("reads the shared set from the named portal, compared lowercase", () => {
    const older = { ...ENTRY, portal: addr(0x40), token: addr(0x41) }
    const out = extractSharedAddresses(manifest(older, ENTRY), older.portal.toUpperCase())
    expect(out.token).toBe(older.token)
  })

  it("carries the registration handles when the entry publishes them", () => {
    const out = extractSharedAddresses(
      manifest({ ...ENTRY, registrationController: addr(12), namePortal: addr(13) }),
    )
    expect(out.registrationController).toBe(addr(12))
    expect(out.namePortal).toBe(addr(13))
  })

  it("treats zkTranscriptLib as optional (undefined when zero/absent)", () => {
    const zero = extractSharedAddresses(
      manifest({ ...ENTRY, zkTranscriptLib: "0x" + "0".repeat(40) }),
    )
    expect(zero.zkTranscriptLib).toBeUndefined()
    const { zkTranscriptLib: _drop, ...absent } = ENTRY
    expect(extractSharedAddresses(manifest(absent)).zkTranscriptLib).toBeUndefined()
    expect(extractSharedAddresses(manifest(absent)).token).toBe(ENTRY.token)
  })

  it("fails loudly on a missing shared field (never a silent fresh deploy)", () => {
    const { nameRegistry: _drop, ...missing } = ENTRY
    expect(() => extractSharedAddresses(manifest(missing))).toThrow(/nameRegistry is missing/)
  })

  it("rejects the zero address for a required shared field", () => {
    expect(() =>
      extractSharedAddresses(manifest({ ...ENTRY, token: "0x" + "0".repeat(40) })),
    ).toThrow(/token is missing or not a non-zero L1 address/)
  })

  it("rejects a malformed address in the source manifest", () => {
    expect(() => extractSharedAddresses(manifest({ ...ENTRY, paymaster: "0xnothex" }))).toThrow(
      /paymaster/,
    )
  })

  it("refuses a source from before the per-intent SIPA factories", () => {
    const { depositSIPAFactory: _drop, ...single } = ENTRY
    expect(() => extractSharedAddresses(manifest({ ...single, sipaFactory: addr(5) }))).toThrow(
      /names the single sipaFactory/,
    )
  })

  it("fails when there is no deployment to adopt from", () => {
    expect(() => extractSharedAddresses(manifest())).toThrow(/no deployments/)
    expect(() => extractSharedAddresses({ schemaVersion: "3", shared: {} })).toThrow(
      /unsupported schemaVersion/,
    )
    expect(() => extractSharedAddresses(manifest(ENTRY), addr(0x99))).toThrow(/no deployment/)
  })
})
