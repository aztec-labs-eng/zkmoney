import { mkdtempSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { describe, expect, it } from "vitest"
import {
  deploymentHoldings,
  extractPinnedOxideEnvTuple,
  migrationSources,
  oxideManifestEntries,
  pinnedOxideDeployment,
} from "@obsidion/core/oxide"
import {
  newestPortal,
  nextSandboxLabel,
  readSandboxManifest,
  sandboxDeployment,
  sandboxManifest,
  sandboxPortal,
  sandboxTuple,
  skyOutputs,
  upsertDeployment,
  withDeploymentFeature,
  type OxideSandboxOutputs,
  type SandboxDeployment,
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
  "frozenDepositsRefundVerifier",
  "unprocessedDepositRefundVerifier",
  "frozenNotesRefundVkSha256",
  "frozenDepositsRefundVkSha256",
  "unprocessedDepositRefundVkSha256",
  "depositSubsidy",
  "withdrawalSubsidy",
  "proverSubsidy",
  "plainWithdrawalExecutor",
  "operationExecutor",
  "fpcBeneficiary",
  "fpcBeneficiarySalt",
  "forwardingTable",
  "feeToken",
  "nameRegistry",
  "accountMetadataRegistry",
  "namePortal",
  "depositSIPAFactory",
  "registrationSIPAFactory",
  "addPasskeySIPAFactory",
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
  "resolverOperator",
  "accountServiceUrl",
]

const outputs = (n: string): OxideSandboxOutputs => ({
  bridgeKey: "dai",
  token: L1("2"),
  registry: L1("3"),
  accountMetadataRegistry: L1("f"),
  accountFactory: L1("4"),
  paymaster: L1("5"),
  depositSIPAFactory: L1("6"),
  registrationSIPAFactory: L1("6"),
  addPasskeySIPAFactory: L1("6"),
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
  deployedAtBlock: "7",
  enclaveUrl: "http://localhost:5071/rpc",
  pcr0: "0x" + "c".repeat(96),
  chainId: "31337",
  entryPoint: L1("9"),
  ensDomain: "sandbox.oxide",
  ensNode: "",
  resolverGatewayUrl: "http://localhost:5070/{sender}/{data}.json",
  resolverOperator: L1("a"),
  accountServiceUrl: "http://localhost:5060",
  fpcBeneficiary: L2("d"),
  fpcBeneficiarySalt: L2("e"),
}

/** The bridge of a deployment as the wallet reads it: the deployment's fields beside its own. Default: the last. */
const entryOf = (deployment: SandboxDeployment, i = -1): Record<string, unknown> =>
  oxideManifestEntries(sandboxManifest([deployment])).at(i)!

const portalOf = (deployment: SandboxDeployment): string => deployment.bridges.at(-1)!.portal

describe("sandboxDeployment", () => {
  it("starts each bridge that names no block of its own at the deployment's block", () => {
    const { bridges } = sandboxDeployment(outputs("1"), META)
    expect(bridges.length).toBeGreaterThan(0)
    for (const bridge of bridges) expect(bridge).toMatchObject({ deployedAtBlock: "7" })
  })

  it("carries every field the oxide entry schema requires, labelled sandbox", () => {
    const deployment = sandboxDeployment(outputs("1"), META)
    const entry = entryOf(deployment)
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
      fpcBeneficiary: META.fpcBeneficiary,
      fpcBeneficiarySalt: META.fpcBeneficiarySalt,
    })
    expect(entry.deployedAt).toBe(entry.updatedAt)
    expect(deployment).not.toHaveProperty("protocols")
    expect(deployment).not.toHaveProperty("swapEscrowFactoryV2")
    expect(deployment.bridges[0]).not.toHaveProperty("fpcFunder")
    const { namePortal: _absent, ...bare } = outputs("1")
    expect(sandboxDeployment(bare, META).namePortal).toBe(L1("0"))
    const rooted = sandboxDeployment(
      { ...outputs("1"), fpcFunder: L1("8"), firstProverProofSubmitter: L1("6") },
      META,
    )
    expect(rooted.bridges[0]).toMatchObject({
      fpcFunder: L1("8"),
      firstProverProofSubmitter: L1("6"),
    })
  })

  it("keeps the deployment's fields on the deployment and each bridge's on its bridge", () => {
    const deployment = sandboxDeployment(outputs("1"), META)
    expect(deployment).not.toHaveProperty("portal")
    expect(deployment).toMatchObject({
      forwardingTable: "0x" + "fb".repeat(20),
      nameRegistry: L1("3"),
    })
    expect(deployment.bridges).toEqual([
      expect.objectContaining({
        portal: L1("1"),
        token: L1("2"),
        l2Token: L2("1"),
        plainWithdrawalExecutor: L1("7"),
        depositSubsidy: L1("9"),
      }),
    ])
    expect(deployment.bridges[0]).not.toHaveProperty("forwardingTable")
    expect(deployment.bridges[0]).not.toHaveProperty("label")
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
    const deployment = sandboxDeployment(
      { ...outputs("1"), swapEscrowFactoryV2: L1("5"), linkSipaFactory: L1("6") },
      { ...META, gitSha: "A".repeat(40) },
    )
    const { tuple } = extractPinnedOxideEnvTuple(sandboxManifest([deployment]), {
      portal: L1("1"),
    })
    expect(tuple.version).toBe("sandbox")
    expect(tuple.registry).toBe(L1("3"))
    expect(tuple.swapEscrowFactoryV2).toBe(L1("5"))
    expect(tuple.linkSipaFactory).toBe(L1("6"))
    expect(tuple.gitSha).toBe("a".repeat(40))
    expect(tuple.sipaRecoveryProtocol).toBe("account")
    expect(tuple.plainWithdrawalExecutor).toBe(L1("7"))
    expect(tuple.l2Broadcaster).toBe(L2("b"))
    expect(tuple.forwardingTable).toBe("0x" + "fb".repeat(20))
    expect(tuple.feeToken).toBe(L1("2"))
  })
})

describe("upsertDeployment", () => {
  it("appends a new deployment after the retired ones", () => {
    const a = sandboxDeployment(outputs("1"), META)
    const b = sandboxDeployment(outputs("2"), { ...META, label: "sandbox-1" })
    const doc = upsertDeployment(sandboxManifest([a]), b)
    expect(doc.deployments.map(portalOf)).toEqual([portalOf(a), portalOf(b)])
    expect(
      migrationSources(
        doc,
        sandboxTuple(doc, portalOf(b)),
        new Set([portalOf(a).toLowerCase()]),
      ).map((t) => t.portal),
    ).toEqual([portalOf(a)])
  })

  it("leaves every existing deployment byte-identical across a roll", () => {
    const a = sandboxDeployment(outputs("1"), META)
    const b = sandboxDeployment(outputs("2"), { ...META, label: "sandbox-1" })
    const live = sandboxManifest([a, b])
    const before = JSON.stringify(live.deployments)
    const c = sandboxDeployment(outputs("3"), { ...META, label: nextSandboxLabel(live) })
    const rolled = upsertDeployment(live, c)
    expect(JSON.stringify(rolled.deployments.slice(0, 2))).toBe(before)
    expect(c.label).toBe("sandbox-2")
  })

  it("gives every deployment its own label, as the relayer requires", () => {
    const a = sandboxDeployment(outputs("1"), META)
    expect(nextSandboxLabel(sandboxManifest([]))).toBe("sandbox")
    expect(nextSandboxLabel(sandboxManifest([a]))).toBe("sandbox-1")
    expect(() =>
      upsertDeployment(sandboxManifest([a]), sandboxDeployment(outputs("2"), META)),
    ).toThrow(/label sandbox/)
  })

  it("keeps the frozen chain handles of a republished deployment", () => {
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

  it("replaces a republished deployment in place, its portals compared lowercase", () => {
    const a = sandboxDeployment(outputs("1"), META)
    const b = sandboxDeployment(outputs("2"), { ...META, label: "sandbox-1" })
    const again = {
      ...a,
      enclaveUrl: "http://x/rpc",
      bridges: a.bridges.map((bridge) => ({
        ...bridge,
        portal: bridge.portal.toUpperCase().replace("0X", "0x"),
      })),
    }
    const doc = upsertDeployment(sandboxManifest([a, b]), again)
    expect(doc.deployments.map((d) => d.enclaveUrl)).toEqual(["http://x/rpc", META.enclaveUrl])
    expect(portalOf(doc.deployments[0]!)).toBe(portalOf(again))
  })

  it("refuses a deployment that lists a bridge of another", () => {
    const a = sandboxDeployment(outputs("1"), META)
    const live = sandboxManifest([a])
    expect(() =>
      upsertDeployment(live, sandboxDeployment(outputs("1"), { ...META, label: "sandbox-1" })),
    ).toThrow(/lists bridge .* of deployment sandbox/)
  })

  it("names the newest portal", () => {
    const a = sandboxDeployment(outputs("1"), META)
    expect(newestPortal(sandboxManifest([a]))).toBe(portalOf(a))
    expect(() => newestPortal(sandboxManifest([]))).toThrow(/no deployments/)
  })
})

describe("sandboxManifest", () => {
  it("is the schema 5 document the wallet reads, one deployment per label", () => {
    const a = sandboxDeployment(outputs("1"), META)
    const b = sandboxDeployment(outputs("2"), { ...META, label: "sandbox-1" })
    const live = sandboxManifest([a, b])
    expect(live.schemaVersion).toBe("5")
    expect(live.deployments.map((d) => d.label)).toEqual(["sandbox", "sandbox-1"])
    expect(sandboxTuple(live, portalOf(b))).toEqual(
      extractPinnedOxideEnvTuple(live, { portal: portalOf(b) }).tuple,
    )
    expect(newestPortal(live)).toBe(portalOf(b))
  })
})

describe("readSandboxManifest", () => {
  it("reads the schema 5 document the sandbox writes, and refuses anything else", () => {
    const dir = mkdtempSync(join(tmpdir(), "sandbox-manifest-"))
    const path = join(dir, "sandbox.json")
    const live = sandboxManifest([
      sandboxDeployment(outputs("1"), META),
      sandboxDeployment(outputs("2"), { ...META, label: "sandbox-1" }),
    ])
    writeFileSync(path, JSON.stringify(live))
    expect(readSandboxManifest(path)).toEqual(live)
    writeFileSync(
      path,
      JSON.stringify({ schemaVersion: "4", deployments: oxideManifestEntries(live) }),
    )
    expect(() => readSandboxManifest(path)).toThrow(/not schema 5/)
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

describe("a deployment with two bridges", () => {
  const A = (n: string) => "0x" + n.repeat(20)
  const SKY_FACTORY = A("61")
  const twoRows = (n = "1"): OxideSandboxOutputs => ({
    ...outputs(n),
    ...skyOutputs({
      daiRow: "dai",
      bridge: {
        key: "susds",
        token: A("5d"),
        portal: A(`5${n}`),
        l2Token: L2("5"),
        deployedAtBlock: "42",
        depositSubsidy: A("62"),
        withdrawalSubsidy: A("5f"),
        proverSubsidy: A("60"),
        plainWithdrawalExecutor: A("5a"),
      },
      skyWithdrawalExecutor: A("5e"),
      skyEscrowFactory: SKY_FACTORY,
    }),
  })

  it("serves one schema 5 deployment whose bridges are the table's rows, the fee token's last", () => {
    const doc = sandboxManifest([sandboxDeployment(twoRows(), META)])
    expect(doc.deployments).toHaveLength(1)
    const [deployment] = doc.deployments
    expect(deployment).toMatchObject({
      label: "sandbox",
      forwardingTable: "0x" + "fb".repeat(20),
      feeToken: L1("2"),
      l2Broadcaster: L2("b"),
      enclaveUrl: META.enclaveUrl,
      features: {
        "fea-sky-sandbox": {
          project: "sky",
          bridges: { sUsds: "brg-susds-sandbox", dai: "brg-dai-sandbox" },
          contracts: { skyWithdrawalExecutor: A("5e"), skyEscrowFactory: SKY_FACTORY },
        },
      },
    })
    expect(deployment!.bridges).toEqual([
      expect.objectContaining({
        bridgeId: "brg-susds-sandbox",
        portal: A("51"),
        token: A("5d"),
        underlying: A("5d"),
        deployedAtBlock: "42",
        depositSubsidy: A("62"),
        plainWithdrawalExecutor: A("5a"),
      }),
      expect.objectContaining({
        bridgeId: "brg-dai-sandbox",
        portal: L1("1"),
        token: L1("2"),
        depositSubsidy: L1("9"),
      }),
    ])
    expect(newestPortal(doc)).toBe(L1("1"))
  })

  it("parses every bridge with the wallet reader, each with the deployment's fields", () => {
    const doc = sandboxManifest([sandboxDeployment(twoRows(), META)])
    const dai = extractPinnedOxideEnvTuple(doc, { portal: L1("1") }).tuple
    const sky = extractPinnedOxideEnvTuple(doc, { portal: A("51") }).tuple
    expect(sky).toMatchObject({
      version: dai.version,
      token: A("5d"),
      feeToken: dai.token,
      forwardingTable: dai.forwardingTable,
      enclaveUrl: dai.enclaveUrl,
      l2Broadcaster: dai.l2Broadcaster,
      plainWithdrawalExecutor: A("5a"),
      bridgeId: "brg-susds-sandbox",
      features: dai.features,
    })
    expect(sky.skyEscrowFactory).toBeUndefined()
    expect(sky.features).toEqual([
      {
        id: "fea-sky-sandbox",
        project: "sky",
        bridges: { sUsds: "brg-susds-sandbox", dai: "brg-dai-sandbox" },
        contracts: { skyWithdrawalExecutor: A("5e"), skyEscrowFactory: SKY_FACTORY },
        variables: {},
      },
    ])
    expect(
      migrationSources(doc, dai, new Set([A("51").toLowerCase()])).map((t) => t.portal),
    ).toEqual([A("51")])
  })

  it("serves the stablecoin withdrawal executor and subsidy on the fee token's bridge alone", () => {
    const outputs = {
      ...twoRows(),
      stablecoinWithdrawalExecutor: A("5b"),
      stablecoinWithdrawalSubsidy: A("5c"),
    }
    const doc = sandboxManifest([sandboxDeployment(outputs, META)])
    const dai = extractPinnedOxideEnvTuple(doc, { portal: L1("1") }).tuple
    const sky = extractPinnedOxideEnvTuple(doc, { portal: A("51") }).tuple
    expect(dai).toMatchObject({
      stablecoinWithdrawalExecutor: A("5b"),
      stablecoinWithdrawalSubsidy: A("5c"),
    })
    expect(sky.stablecoinWithdrawalExecutor).toBeUndefined()
    expect(sky.stablecoinWithdrawalSubsidy).toBeUndefined()
  })

  it("reads as one Sky escrow holding of the sUSDS bridge, moved to and from the fee token's", () => {
    const doc = sandboxManifest([sandboxDeployment(twoRows(), META)])
    const { deployment } = pinnedOxideDeployment(doc, { portal: L1("1") })
    const { holdings, rejected } = deploymentHoldings(deployment)
    expect(rejected).toEqual([])
    expect(holdings).toHaveLength(1)
    expect(holdings[0]).toMatchObject({
      id: "fea-sky-sandbox",
      rail: "skyEscrow",
      l2Token: L2("5"),
      held: { underlying: A("5d"), portal: A("51") },
      base: { underlying: L1("2"), portal: L1("1") },
      escrow: { factory: SKY_FACTORY, withdrawalExecutor: A("5e") },
    })
  })

  it("reads the document it writes", () => {
    const live = sandboxManifest([sandboxDeployment(twoRows(), META)])
    expect(sandboxTuple(live, A("51")).token).toBe(A("5d"))
    expect(newestPortal(live)).toBe(L1("1"))
  })

  it("names the fee token's bridge by its underlying, past a Sky bridge paid in the fee token", () => {
    const deployment = sandboxDeployment(twoRows(), META)
    const [sky, dai] = deployment.bridges
    const live = sandboxManifest([
      { ...deployment, bridges: [{ ...sky!, token: dai!.token }, dai!] },
    ])
    expect(newestPortal(live)).toBe(L1("1"))
  })

  it("round-trips through the file it writes", () => {
    const dir = mkdtempSync(join(tmpdir(), "sandbox-manifest-"))
    const path = join(dir, "sandbox.json")
    const live = sandboxManifest([sandboxDeployment(twoRows(), META)])
    writeFileSync(path, JSON.stringify(live))
    expect(readSandboxManifest(path)).toEqual(live)
  })

  it("refuses a bridge that another deployment lists", () => {
    const live = sandboxManifest([sandboxDeployment(twoRows(), META)])
    const [sky] = sandboxDeployment(twoRows(), META).bridges
    const stray = sandboxDeployment(outputs("3"), { ...META, label: "sandbox-1" })
    expect(() => upsertDeployment(live, { ...stray, bridges: [sky!, ...stray.bridges] })).toThrow(
      new RegExp(`lists bridge ${A("51")} of deployment sandbox`),
    )
  })

  it("refuses a feature that binds no bridge of the deployment, and a row listed twice", () => {
    const stray = twoRows()
    stray.features!.sky!.bridges.sUsds = "usdc"
    expect(() => sandboxDeployment(stray, META)).toThrow(/binds usdc/)
    const twice = twoRows()
    twice.bridges![0]!.key = "dai"
    expect(() => sandboxDeployment(twice, META)).toThrow(/row twice/)
  })

  it("keeps both bridges on republish and takes the next label for a roll", () => {
    const live = sandboxManifest([sandboxDeployment(twoRows(), META)])
    const republished = upsertDeployment(
      live,
      sandboxDeployment(twoRows(), { ...META, enclaveUrl: "http://x/rpc" }),
    )
    expect(republished.deployments[0]!.bridges.map((b) => b.portal)).toEqual([A("51"), L1("1")])
    expect(oxideManifestEntries(republished).map((e) => e.enclaveUrl)).toEqual([
      "http://x/rpc",
      "http://x/rpc",
    ])
    expect(republished.deployments[0]!.deployedAt).toBe(live.deployments[0]!.deployedAt)
    expect(() =>
      upsertDeployment(
        live,
        sandboxDeployment({ ...twoRows(), bridges: [], features: undefined }, META),
      ),
    ).toThrow(new RegExp(`drops bridge ${A("51")}`))
    expect(nextSandboxLabel(live)).toBe("sandbox-1")
    const rolled = upsertDeployment(
      live,
      sandboxDeployment(outputs("2"), { ...META, label: nextSandboxLabel(live) }),
    )
    expect(newestPortal(rolled)).toBe(L1("2"))
    expect(() =>
      upsertDeployment(
        live,
        sandboxDeployment({ ...outputs("3"), forwardingTable: A("fc") }, META),
      ),
    ).toThrow(/takes label sandbox/)
  })

  it("publishes feature variables and sets a feature on every bridge of its deployment", () => {
    const rows = twoRows()
    rows.features!.sky!.variables = { mode: "stake" }
    const live = sandboxManifest([sandboxDeployment(rows, META)])
    expect(live.deployments[0]!.features).toMatchObject({
      "fea-sky-sandbox": { variables: { mode: "stake" } },
    })
    const migration = (source: string) => ({
      project: "migration",
      bridges: { destination: "brg-dai-sandbox" },
      contracts: { migrationExecutor: A("71"), migrationExecutorSubsidy: A("72") },
      variables: { sourcePortal: source, payoutToken: L1("2"), operationExecutorCodeHash: L2("c") },
    })
    const sameSource = (_: string, f: { variables?: Record<string, string> }) =>
      f.variables?.sourcePortal === A("51")
    const first = withDeploymentFeature(
      live,
      "sandbox",
      "fea-migration-a-sandbox",
      migration(A("51")),
    )
    const moved = withDeploymentFeature(
      first,
      "sandbox",
      "fea-migration-b-sandbox",
      migration(A("51")),
      sameSource,
    )
    const [deployment] = moved.deployments
    expect(Object.keys(deployment!.features as object)).toEqual([
      "fea-sky-sandbox",
      "fea-migration-b-sandbox",
    ])
    expect(
      oxideManifestEntries(moved).map((e) => Object.keys(e.features as object).length),
    ).toEqual([2, 2])
    const tuple = extractPinnedOxideEnvTuple(moved, {
      portal: L1("1"),
    }).tuple
    expect(tuple.features?.find((f) => f.project === "migration")).toMatchObject({
      id: "fea-migration-b-sandbox",
      variables: { sourcePortal: A("51") },
    })
    expect(() =>
      withDeploymentFeature(live, "sandbox", "x", {
        ...migration(A("51")),
        bridges: { destination: "brg-usdc" },
      }),
    ).toThrow(/binds brg-usdc/)
    expect(() => withDeploymentFeature(live, "sandbox-9", "x", migration(A("51")))).toThrow(
      /no deployment sandbox-9/,
    )
  })
})
