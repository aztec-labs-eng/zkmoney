import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { registryCandidateProbe } from "../../src/oxide/registryCandidateProbe"
import { deriveBootstrapKey } from "../../src/oxide/oxideAccountKeys"

const FACTORY = "0x00000000000000000000000000000000000000f1"
const REGISTRY = "0x00000000000000000000000000000000000000f2"
const METADATA = "0x00000000000000000000000000000000000000f3"
const ACCOUNT = "0x00000000000000000000000000000000000000aa"
const L2 = `0x${"11".repeat(32)}`
const ZERO_HASH = `0x${"00".repeat(32)}`

function probeWith(user: { nameHash: string; l2Address: string | null }) {
  const predictAccountAddress = vi.fn(async () => ACCOUNT as `0x${string}`)
  const readNameOf = vi.fn(async () => user.nameHash as `0x${string}`)
  const readAccountMetadataRegistry = vi.fn(async () => METADATA as `0x${string}`)
  const readUserRecord = vi.fn(async () =>
    user.l2Address === null ? null : ({ l2Address: user.l2Address, rollupVersion: 3n } as never),
  )
  const probe = registryCandidateProbe({
    reader: { predictAccountAddress, readNameOf, readAccountMetadataRegistry, readUserRecord },
    accountFactory: FACTORY,
    registry: REGISTRY,
  })
  return { probe, predictAccountAddress, readNameOf, readAccountMetadataRegistry, readUserRecord }
}

describe("registryCandidateProbe", () => {
  const msk = Fr.random()

  it("anchors when the predicted account is named and registered under the candidate's address", async () => {
    const { probe, predictAccountAddress, readNameOf, readUserRecord } = probeWith({
      nameHash: `0x${"ab".repeat(32)}`,
      l2Address: L2,
    })
    expect(await probe(msk, L2.toUpperCase())).toBe("anchored")
    expect(predictAccountAddress).toHaveBeenCalledWith(FACTORY, deriveBootstrapKey(msk).address)
    expect(readNameOf).toHaveBeenCalledWith(REGISTRY, ACCOUNT)
    expect(readUserRecord).toHaveBeenCalledWith(METADATA, ACCOUNT)
  })

  it("an unnamed account is absent, and its record is never read", async () => {
    const { probe, readUserRecord } = probeWith({ nameHash: ZERO_HASH, l2Address: L2 })
    expect(await probe(msk, L2)).toBe("absent")
    expect(readUserRecord).not.toHaveBeenCalled()
  })

  it("a named account with no metadata record is absent", async () => {
    const { probe } = probeWith({ nameHash: `0x${"ab".repeat(32)}`, l2Address: null })
    expect(await probe(msk, L2)).toBe("absent")
  })

  it("a record registered under another L2 address is absent for this candidate", async () => {
    const { probe } = probeWith({
      nameHash: `0x${"ab".repeat(32)}`,
      l2Address: `0x${"22".repeat(32)}`,
    })
    expect(await probe(msk, L2)).toBe("absent")
  })

  it("an RPC failure propagates", async () => {
    const probe = registryCandidateProbe({
      reader: {
        predictAccountAddress: async () => ACCOUNT,
        readNameOf: async () => {
          throw new Error("rpc down")
        },
        readAccountMetadataRegistry: async () => METADATA,
        readUserRecord: async () => null,
      },
      accountFactory: FACTORY,
      registry: REGISTRY,
    })
    await expect(probe(msk, L2)).rejects.toThrow(/rpc down/)
  })
})
