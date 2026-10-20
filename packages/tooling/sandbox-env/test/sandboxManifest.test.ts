import { mkdtempSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { describe, expect, it } from "vitest"
import { extractPinnedOxideEnvTuple, migrationSources } from "@obsidion/core/oxide"
import {
  newestPortal,
  nextSandboxLabel,
  sandboxManifestDocument,
  readSandboxManifest,
  sandboxDeployment,
  sandboxManifest,
  sandboxPortal,
  sandboxTuple,
  skyDeployment,
  reusableSky,
  upsertDeployment,
  withSkyDeployment,
  type OxideSandboxOutputs,
  type SkySandboxOutputs,
} from "../scripts/sandboxManifest.js"

const L1 = (n: string) => "0x" + n.repeat(40)
const L2 = (n: string) => "0x" + n.repeat(64)

const REQUIRED_ENTRY_FIELDS = [
  "portal",
  "label",
  "deployedAt",
  "updatedAt",
  "gitSha",
  "rollupVersion",
  "chainId",
  "withdrawalProtocol",
  "l2Token",
  "l2Broadcaster",
  "enclaveUrl",
  "pcr0",
  "frozenNotesRefundVerifier",
  "frozenDepositRefundVerifier",
  "unprocessedDepositRefundVerifier",
  "frozenNotesRefundVkSha256",
  "frozenDepositRefundVkSha256",
  "unprocessedDepositRefundVkSha256",
  "depositSubsidy",
  "withdrawalSubsidy",
  "proverSubsidy",
  "plainWithdrawalExecutor",
  "operationExecutor",
  "fpcFunder",
  "fpcBeneficiary",
  "fpcBeneficiarySalt",
  "forwardingTable",
  "feeToken",
  "nameRegistry",
  "accountMetadataRegistry",
  "namePortal",
  "sipaFactory",
  "sipaResolver",
  "token",
  "resolverProofVerifier",
  "zkTranscriptLib",
  "certManager",
  "nitroValidator",
  "accountFactory",
  "entryPoint",
  "paymaster",
  "ensDomain",
  "ensNode",
  "resolverGatewayUrl",
  "accountServiceUrl",
]

const outputs = (n: string): OxideSandboxOutputs => ({
  token: L1("2"),
  registry: L1("3"),
  accountMetadataRegistry: L1("f"),
  accountFactory: L1("4"),
  paymaster: L1("5"),
  sipaFactory: L1("6"),
  sipaResolver: L1("e"),
  resolverProofVerifier: L1("8"),
  registrationController: L1("d"),
  namePortal: L1("c"),
  portal: L1(n),
  forwardingTable: "0x" + "fb".repeat(20),
  feeToken: L1("2"),
  depositSubsidy: L1("9"),
  withdrawalSubsidy: L1("b"),
  proverSubsidy: L1("a"),
  plainWithdrawalExecutor: L1("7"),
  operationExecutor: L1("1"),
  l2Token: L2(n),
  l2Broadcaster: L2("b"),
  rollupVersion: "7",
})

const META = {
  enclaveUrl: "http://localhost:5071/rpc",
  pcr0: "0x" + "c".repeat(96),
  chainId: "31337",
  entryPoint: L1("9"),
  ensDomain: "sandbox.oxide",
  ensNode: "",
  resolverGatewayUrl: "http://localhost:5070/{sender}/{data}.json",
  accountServiceUrl: "http://localhost:5060",
  fpcBeneficiary: L2("d"),
  fpcBeneficiarySalt: L2("e"),
}

describe("sandboxDeployment", () => {
  it("carries every field the oxide entry schema requires, labelled sandbox", () => {
    const entry = sandboxDeployment(outputs("1"), META)
    for (const field of REQUIRED_ENTRY_FIELDS) expect(entry, field).toHaveProperty(field)
    expect(entry).toMatchObject({
      label: "sandbox",
      gitSha: "0".repeat(40),
      pcr0: "c".repeat(96),
      frozenNotesRefundVkSha256: "0".repeat(64),
      frozenNotesRefundVerifier: L1("0"),
      nameRegistry: L1("3"),
      registrationController: L1("d"),
      namePortal: L1("c"),
      fpcFunder: L1("0"),
      fpcBeneficiary: META.fpcBeneficiary,
      fpcBeneficiarySalt: META.fpcBeneficiarySalt,
    })
    expect(entry.deployedAt).toBe(entry.updatedAt)
    expect(entry).not.toHaveProperty("schemaVersion")
    expect(entry).not.toHaveProperty("protocols")
    expect(entry).not.toHaveProperty("swapEscrowFactoryV2")
    const { namePortal: _absent, ...bare } = outputs("1")
    expect(sandboxDeployment(bare, META).namePortal).toBe(L1("0"))
  })

  it("refuses a zero subsidy or executor, which the relayer would refuse at start", () => {
    for (const key of [
      "depositSubsidy",
      "withdrawalSubsidy",
      "proverSubsidy",
      "plainWithdrawalExecutor",
    ] as const) {
      expect(() => sandboxDeployment({ ...outputs("1"), [key]: L1("0") }, META), key).toThrow(
        new RegExp(key),
      )
    }
    expect(() => sandboxDeployment({ ...outputs("1"), withdrawalSubsidy: "0x0" }, META)).toThrow(
      /withdrawalSubsidy/,
    )
  })

  it("parses with the wallet reader", () => {
    const entry = sandboxDeployment(
      { ...outputs("1"), swapEscrowFactoryV2: L1("5"), updateMetadataSIPAImplementation: L1("6") },
      { ...META, gitSha: "A".repeat(40) },
    )
    const { tuple } = extractPinnedOxideEnvTuple(sandboxManifest([entry]), { portal: L1("1") })
    expect(tuple.version).toBe("sandbox")
    expect(tuple.registry).toBe(L1("3"))
    expect(tuple.swapEscrowFactoryV2).toBe(L1("5"))
    expect(tuple.gitSha).toBe("a".repeat(40))
    expect(tuple.sipaRecoveryProtocol).toBe("account")
    expect(tuple.plainWithdrawalExecutor).toBe(L1("7"))
    expect(tuple.l2Broadcaster).toBe(L2("b"))
    expect(tuple.forwardingTable).toBe("0x" + "fb".repeat(20))
    expect(tuple.feeToken).toBe(L1("2"))
    // The wallet routes a migration through the metadata flow only when the entry names it.
    expect(tuple.updateMetadataSIPAImplementation).toBe(L1("6"))
  })
})

describe("upsertDeployment", () => {
  it("appends a new portal after the retired ones", () => {
    const a = sandboxDeployment(outputs("1"), META)
    const b = sandboxDeployment(outputs("2"), { ...META, label: "sandbox-1" })
    const doc = upsertDeployment(sandboxManifest([a]), b)
    expect(doc.deployments.map((d) => d.portal)).toEqual([a.portal, b.portal])
    expect(migrationSources(doc, sandboxTuple(doc, b.portal)).map((t) => t.portal)).toEqual([
      a.portal,
    ])
  })

  it("leaves every existing entry byte-identical across a roll", () => {
    const a = sandboxDeployment(outputs("1"), META)
    const b = sandboxDeployment(outputs("2"), { ...META, label: "sandbox-1" })
    const live = sandboxManifest([a, b])
    const before = JSON.stringify(live.deployments)
    const c = sandboxDeployment(outputs("3"), { ...META, label: nextSandboxLabel(live) })
    const rolled = upsertDeployment(live, c)
    expect(JSON.stringify(rolled.deployments.slice(0, 2))).toBe(before)
    expect(c.label).toBe("sandbox-2")
  })

  it("gives every entry its own label, as the relayer requires", () => {
    const a = sandboxDeployment(outputs("1"), META)
    expect(nextSandboxLabel(sandboxManifest([]))).toBe("sandbox")
    expect(nextSandboxLabel(sandboxManifest([a]))).toBe("sandbox-1")
    expect(() =>
      upsertDeployment(sandboxManifest([a]), sandboxDeployment(outputs("2"), META)),
    ).toThrow(/label sandbox/)
  })

  it("keeps the frozen chain handles of a republished portal", () => {
    const a = sandboxDeployment(outputs("1"), { ...META, ensNode: "" })
    const live = sandboxManifest([a])
    expect(() =>
      upsertDeployment(
        live,
        sandboxDeployment({ ...outputs("1"), plainWithdrawalExecutor: L1("f") }, META),
      ),
    ).toThrow(/frozen field plainWithdrawalExecutor/)
    const moved = upsertDeployment(
      live,
      sandboxDeployment(outputs("1"), { ...META, enclaveUrl: "http://x/rpc", ensNode: L2("1") }),
    )
    expect(moved.deployments[0]?.enclaveUrl).toBe("http://x/rpc")
    expect(moved.deployments[0]?.ensNode).toBe(L2("1"))
    expect(moved.deployments[0]?.deployedAt).toBe(a.deployedAt)
    expect(() =>
      upsertDeployment(moved, sandboxDeployment(outputs("1"), { ...META, ensNode: L2("2") })),
    ).toThrow(/frozen field ensNode/)
  })

  it("replaces a republished portal in place, compared lowercase", () => {
    const a = sandboxDeployment(outputs("1"), META)
    const b = sandboxDeployment(outputs("2"), { ...META, label: "sandbox-1" })
    const again = {
      ...a,
      portal: a.portal.toUpperCase().replace("0X", "0x"),
      enclaveUrl: "http://x/rpc",
    }
    const doc = upsertDeployment(sandboxManifest([a, b]), again)
    expect(doc.deployments.map((d) => d.enclaveUrl)).toEqual([META.enclaveUrl, "http://x/rpc"])
    expect(doc.deployments.at(-1)?.portal).toBe(again.portal)
  })

  it("names the newest portal", () => {
    const a = sandboxDeployment(outputs("1"), META)
    const doc = sandboxManifest([a])
    expect(newestPortal(doc)).toBe(a.portal)
    expect(() => newestPortal(sandboxManifest([]))).toThrow(/no deployments/)
  })
})

describe("sandboxManifestDocument", () => {
  it("serves each entry as a schema 5 deployment with one bridge", () => {
    const a = sandboxDeployment(outputs("1"), META)
    const b = sandboxDeployment(outputs("2"), { ...META, label: "sandbox-1" })
    const doc = sandboxManifestDocument(sandboxManifest([a, b]))
    expect(doc.schemaVersion).toBe("5")
    expect(doc.deployments.map((d) => d.label)).toEqual(["sandbox", "sandbox-1"])
    const [first] = doc.deployments
    expect(first).not.toHaveProperty("portal")
    expect(first).toMatchObject({ forwardingTable: a.forwardingTable, nameRegistry: L1("3") })
    expect(first!.bridges).toEqual([
      expect.objectContaining({
        portal: a.portal,
        token: L1("2"),
        l2Token: L2("1"),
        plainWithdrawalExecutor: L1("7"),
        depositSubsidy: L1("9"),
      }),
    ])
    expect(first!.bridges[0]).not.toHaveProperty("forwardingTable")
  })

  it("parses with the wallet reader as the entries it serves", () => {
    const a = sandboxDeployment(outputs("1"), META)
    const b = sandboxDeployment(outputs("2"), { ...META, label: "sandbox-1" })
    const live = sandboxManifest([a, b])
    const doc = sandboxManifestDocument(live)
    expect(sandboxTuple(live, b.portal)).toEqual(
      extractPinnedOxideEnvTuple(doc, { portal: b.portal }).tuple,
    )
    expect(newestPortal(doc)).toBe(b.portal)
  })
})

describe("readSandboxManifest", () => {
  it("reads a schema 5 or schema 4 document as one entry per portal, and refuses anything else", () => {
    const dir = mkdtempSync(join(tmpdir(), "sandbox-manifest-"))
    const path = join(dir, "sandbox.json")
    const live = sandboxManifest([
      sandboxDeployment(outputs("1"), META),
      sandboxDeployment(outputs("2"), { ...META, label: "sandbox-1" }),
    ])
    writeFileSync(path, JSON.stringify(sandboxManifestDocument(live)))
    expect(readSandboxManifest(path)).toEqual(live)
    writeFileSync(path, JSON.stringify(live))
    expect(readSandboxManifest(path)).toEqual(live)
    writeFileSync(path, JSON.stringify({ schemaVersion: "3", versions: {} }))
    expect(() => readSandboxManifest(path)).toThrow(/unsupported schemaVersion/)
    expect(() => readSandboxManifest(join(dir, "missing.json"))).toThrow(/not found/)
  })
})

describe("sandboxPortal", () => {
  it("takes OXIDE_PORTAL, else the pin the sandbox deploy wrote, else refuses", () => {
    const dir = mkdtempSync(join(tmpdir(), "sandbox-env-"))
    const envPath = join(dir, ".env.sandbox")
    expect(sandboxPortal({ OXIDE_PORTAL: L1("1") }, envPath)).toBe(L1("1"))
    writeFileSync(envPath, `NETWORK=sandbox\nOXIDE_PORTAL="${L1("2")}"\n`)
    expect(sandboxPortal({}, envPath)).toBe(L1("2"))
    expect(() => sandboxPortal({}, join(dir, "absent"))).toThrow(/OXIDE_PORTAL/)
    expect(() => sandboxPortal({ OXIDE_PORTAL: "v4" }, envPath)).toThrow(/OXIDE_PORTAL/)
  })
})

describe("withSkyDeployment", () => {
  const A = (n: string) => "0x" + n.repeat(20)
  const SKY: SkySandboxOutputs = {
    portal: A("5c"),
    underlying: A("5d"),
    deployedAtBlock: "42",
    l2Token: L2("5"),
    l2Broadcaster: L2("6"),
    plainWithdrawalExecutor: A("5e"),
    withdrawalSubsidy: A("5f"),
    proverSubsidy: A("60"),
    skyEscrowFactory: A("61"),
  }
  const withSky = (manifest = sandboxManifest([sandboxDeployment(outputs("1"), META)])) => {
    const dai = manifest.deployments.find((d) => d.portal === L1("1"))!
    const sky = skyDeployment(dai, SKY, "http://localhost:5072/rpc")
    return withSkyDeployment(manifest, L1("1"), sky, SKY.skyEscrowFactory)
  }

  it("puts Sky ahead of DAI, which stays the newest, and names the factory on DAI's entry", () => {
    const manifest = withSky()
    expect(manifest.deployments.map((d) => d.label)).toEqual(["sky", "sandbox"])
    expect(newestPortal(manifest)).toBe(L1("1"))
    const dai = sandboxTuple(manifest, L1("1"))
    expect(dai.skyEscrowFactory).toBe(SKY.skyEscrowFactory)
    expect(sandboxTuple(manifest, SKY.portal)).toMatchObject({
      version: "sky",
      token: dai.token,
      rollupVersion: dai.rollupVersion,
      pcr0: dai.pcr0,
      operationExecutor: dai.operationExecutor,
      plainWithdrawalExecutor: SKY.plainWithdrawalExecutor,
      withdrawalSubsidy: SKY.withdrawalSubsidy,
      enclaveUrl: "http://localhost:5072/rpc",
      deployedAtBlock: "42",
    })
  })

  it("replaces an earlier Sky entry, and needs the DAI deployment", () => {
    expect(withSky(withSky()).deployments.filter((d) => d.label === "sky")).toHaveLength(1)
    const sky = skyDeployment(
      sandboxDeployment(outputs("1"), META),
      SKY,
      "http://localhost:5072/rpc",
    )
    expect(() =>
      withSkyDeployment(sandboxManifest([]), L1("1"), sky, SKY.skyEscrowFactory),
    ).toThrow(/no deployment/)
  })

  it("keeps Sky only while the current DAI portal names its factory, so a rolled portal rebuilds it", () => {
    const manifest = withSky()
    expect(reusableSky(manifest, L1("1"))?.portal).toBe(SKY.portal)
    const rolled = upsertDeployment(
      manifest,
      sandboxDeployment(outputs("2"), { ...META, label: "sandbox-2" }),
    )
    expect(reusableSky(rolled, L1("2"))).toBeUndefined()
    expect(reusableSky(rolled, L1("1"))?.portal).toBe(SKY.portal)
  })
})
