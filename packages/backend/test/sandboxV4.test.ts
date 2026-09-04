import { describe, expect, it } from "vitest"
import { extractPinnedOxideEnvTuple, migrationSources } from "@obsidion/core/oxide"
import { manifestV4PathFor, sandboxTuple, sandboxV4FromV3 } from "../scripts/sandboxV4.js"

const L1 = (n: string) => "0x" + n.repeat(40)
const L2 = (n: string) => "0x" + n.repeat(64)
const entry = (n: string, timestamp: string) => ({
  version: "v4",
  gitSha: "local",
  timestamp,
  portal: L1(n),
  pool: L1("a"),
  l2Token: L2(n),
  l2SipaBroadcaster: L2("b"),
  enclaveUrl: "http://localhost:5071/rpc",
  pcr0: "0x" + "c".repeat(96),
  rollupVersion: "7",
})
const shared = {
  chainId: "31337",
  token: L1("2"),
  nameRegistry: L1("3"),
  accountMetadataRegistry: L1("f"),
  namePortal: L1("d"),
  registrationController: L1("e"),
  accountFactory: L1("4"),
  paymaster: L1("5"),
  sipaFactory: L1("6"),
  depositFeeStore: L1("7"),
  resolverProofVerifier: L1("8"),
  entryPoint: L1("9"),
  ensDomain: "sandbox.oxide",
  resolverGatewayUrl: "http://localhost:5070/{sender}/{data}.json",
  accountServiceUrl: "http://localhost:5060",
}
const v3 = (current: ReturnType<typeof entry>, history: ReturnType<typeof entry>[] = []) => ({
  schemaVersion: "3",
  shared,
  versions: { v4: { current, history } },
})

describe("sandboxV4FromV3", () => {
  it("lists history then current, one entry per portal, in schema 1 with the shared handles inlined", () => {
    const a = entry("1", "2026-08-12T00:00:00.000Z")
    const b = entry("2", "2026-08-13T00:00:00.000Z")
    const doc = sandboxV4FromV3(v3(b, [a]), "v4")
    expect(doc.schemaVersion).toBe("4")
    expect(doc.deployments.map((d) => d.portal)).toEqual([a.portal, b.portal])
    expect(doc.deployments.map((d) => d.label)).toEqual(["v4", "v4"])
    const current = doc.deployments[1]!
    expect(current).toMatchObject({
      schemaVersion: "1",
      deployedAt: b.timestamp,
      updatedAt: b.timestamp,
      gitSha: "0".repeat(40),
      chainId: "31337",
      pcr0: "c".repeat(96),
      nameRegistry: shared.nameRegistry,
      accountMetadataRegistry: shared.accountMetadataRegistry,
      namePortal: shared.namePortal,
      registrationController: shared.registrationController,
      token: shared.token,
      protocols: { relayer: "0.1.0", resolver: "0.1.0" },
    })
    expect(current.fpcBeneficiary).toMatch(/^0x[0-9a-f]{64}$/)
    expect(current.fpcBeneficiarySalt).toMatch(/^0x[0-9a-f]{64}$/)
    expect(current.frozenNotesRefundVkSha256).toBe("0".repeat(64))
  })

  it("keeps earlier entries byte-identical across a roll", () => {
    const a = entry("1", "2026-08-12T00:00:00.000Z")
    const b = entry("2", "2026-08-13T00:00:00.000Z")
    const c = entry("3", "2026-08-14T00:00:00.000Z")
    const before = JSON.stringify(sandboxV4FromV3(v3(b, [a]), "v4").deployments.slice(0, 2))
    const after = JSON.stringify(sandboxV4FromV3(v3(c, [a, b]), "v4").deployments.slice(0, 2))
    expect(after).toBe(before)
  })

  it("parses with the wallet reader and sees the retired portals as migration sources", () => {
    const a = entry("1", "2026-08-12T00:00:00.000Z")
    const b = entry("2", "2026-08-13T00:00:00.000Z")
    const doc = sandboxV4FromV3(v3(b, [a]), "v4")
    const { tuple } = extractPinnedOxideEnvTuple(doc, { portal: b.portal })
    expect(tuple.version).toBe("v4")
    expect(tuple.registry).toBe(shared.nameRegistry)
    expect(migrationSources(doc, tuple).sources.map((t) => t.portal)).toEqual([a.portal])
  })

  it("keeps one entry per portal: a republished portal keeps its latest entry, in place", () => {
    const a = entry("1", "2026-08-12T00:00:00.000Z")
    const aAgain = {
      ...entry("1", "2026-08-12T06:00:00.000Z"),
      enclaveUrl: "http://localhost:5072/rpc",
    }
    const b = entry("2", "2026-08-13T00:00:00.000Z")
    const doc = sandboxV4FromV3(v3(b, [a, aAgain]), "v4")
    expect(doc.deployments.map((d) => d.portal)).toEqual([a.portal, b.portal])
    expect(doc.deployments[0]!.updatedAt).toBe(aAgain.timestamp)
    expect(doc.deployments[0]!.enclaveUrl).toBe(aAgain.enclaveUrl)
  })

  it("sandboxTuple pins the stream's current portal", () => {
    const a = entry("1", "2026-08-12T00:00:00.000Z")
    const b = entry("2", "2026-08-13T00:00:00.000Z")
    const tuple = sandboxTuple(v3(b, [a]), "v4")
    expect(tuple.portal).toBe(b.portal)
    expect(tuple.timestamp).toBe(b.timestamp)
    expect(tuple.registry).toBe(shared.nameRegistry)
    expect(tuple.namePortal).toBe(shared.namePortal)
    expect(() => sandboxTuple("not a document", "v4")).toThrow(/not an object/)
  })

  it("reads a pre-split manifest's accountRegistry spelling", () => {
    const { nameRegistry, ...preSplit } = shared
    const b = entry("2", "2026-08-13T00:00:00.000Z")
    const doc = sandboxV4FromV3(
      {
        schemaVersion: "3",
        shared: { ...preSplit, accountRegistry: nameRegistry },
        versions: { v4: { current: b, history: [] } },
      },
      "v4",
    )
    expect(doc.deployments[0]!.nameRegistry).toBe(nameRegistry)
  })

  it("omits the registration handles a band without them carries none of", () => {
    const { namePortal, registrationController, ...bare } = shared
    const b = entry("2", "2026-08-13T00:00:00.000Z")
    const doc = sandboxV4FromV3(
      { schemaVersion: "3", shared: bare, versions: { v4: { current: b, history: [] } } },
      "v4",
    )
    expect(doc.deployments[0]).not.toHaveProperty("namePortal")
    expect(doc.deployments[0]).not.toHaveProperty("registrationController")
  })

  it("refuses a manifest without the version's current entry", () => {
    expect(() => sandboxV4FromV3({ schemaVersion: "3", shared, versions: {} }, "v4")).toThrow(
      /current/,
    )
  })

  it("names the v4 document beside the v3 one", () => {
    expect(manifestV4PathFor("/x/generated/oxide/sandbox.json")).toBe(
      "/x/generated/oxide/sandbox.v4.json",
    )
  })
})
