import { describe, expect, it } from "vitest"
import { parseConfigProfile } from "../src/schema.js"
import { contractVersions } from "../src/walletProfile.js"
import { stagingDoc } from "./fixture.js"

describe("contractVersions", () => {
  it("lists every L2 class of every supported version, current or not, with its interface id when declared", () => {
    const doc = stagingDoc()
    doc.versions["0.0.2"].contracts.paylinkDirect.meta = { interfaceId: "paylink-direct-v3" }
    const rows = contractVersions(parseConfigProfile(doc))

    const versions = new Set(rows.map((r) => r.version))
    expect([...versions].sort()).toEqual(Object.keys(doc.versions).sort())
    expect(rows).toContainEqual({
      version: "0.0.2",
      name: "paylinkDirect",
      classId: doc.versions["0.0.2"].contracts.paylinkDirect.classId,
      interfaceId: "paylink-direct-v3",
    })
    const undeclared = rows.find((r) => r.version === "0.0.1" && r.name === "sponsorFPC")
    expect(undeclared).toEqual({
      version: "0.0.1",
      name: "sponsorFPC",
      classId: doc.versions["0.0.1"].contracts.sponsorFPC.classId,
    })
    expect(rows.every((r) => "classId" in r)).toBe(true)
  })

  it("skips a version of an unknown schema and L1-only entries", () => {
    const doc = stagingDoc()
    doc.versions["9.9.9"] = { schemaVersion: "99", anything: true }
    doc.versions["0.0.2"].contracts.someL1 = { address: "0x" + "1".repeat(40) }
    const rows = contractVersions(parseConfigProfile(doc))
    expect(rows.some((r) => r.version === "9.9.9")).toBe(false)
    expect(rows.some((r) => r.name === "someL1")).toBe(false)
  })
})
