import { mkdtempSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { describe, expect, it } from "vitest"
import {
  extractPinnedOxideEnvTuple,
  migrationSources,
  multiStepFeature,
  pinnedOxideDeployment,
  holdingFeatures,
} from "@obsidion/core/oxide"
import {
  newestPortal,
  nextSandboxLabel,
  sandboxManifestDocument,
  readSandboxManifest,
  sandboxDeployment as sandboxBridges,
  sandboxManifest,
  sandboxPortal,
  sandboxTuple,
  upsertDeployment,
  withDeploymentFeature,
} from "../scripts/sandboxManifest.js"
import type { OxideSandboxOutputs } from "../scripts/sandboxManifest.js"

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
  bridgeKey: "dai",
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

/** The one bridge of a deployment without other rows. */
const sandboxDeployment = (...args: Parameters<typeof sandboxBridges>) => {
  const [entry, ...rest] = sandboxBridges(...args)
  if (!entry || rest.length) throw new Error("expected one bridge")
  return entry
}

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
    const bare = outputs("1")
    delete bare.namePortal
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
      { ...outputs("1"), swapEscrowFactoryV2: L1("5") },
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
  })
})

describe("upsertDeployment", () => {
  it("appends a new portal after the retired ones", () => {
    const a = sandboxDeployment(outputs("1"), META)
    const b = sandboxDeployment(outputs("2"), { ...META, label: "sandbox-1" })
    const doc = upsertDeployment(sandboxManifest([a]), b)
    expect(doc.deployments.map((d) => d.portal)).toEqual([a.portal, b.portal])
    expect(
      migrationSources(doc, sandboxTuple(doc, b.portal), new Set([a.portal.toLowerCase()])).map(
        (t) => t.portal,
      ),
    ).toEqual([a.portal])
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
    expect(doc.deployments.map((d) => d.enclaveUrl)).toEqual(["http://x/rpc", META.enclaveUrl])
    expect(doc.deployments[0]?.portal).toBe(again.portal)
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
    expect((first!.bridges as object[])[0]).not.toHaveProperty("forwardingTable")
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

describe("a deployment with two bridges", () => {
  const A = (n: string) => "0x" + n.repeat(20)
  const SKY_FACTORY = A("61")
  const twoRows = (n = "1"): OxideSandboxOutputs => ({
    ...outputs(n),
    bridges: [
      {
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
    ],
    features: {
      sky: {
        project: "sky",
        bridges: { sUsds: "susds", dai: "dai" },
        contracts: { skyWithdrawalExecutor: A("5e"), skyEscrowFactory: SKY_FACTORY },
      },
    },
  })

  it("serves one schema 5 deployment whose bridges are the table's rows, the fee token's last", () => {
    const doc = sandboxManifestDocument(sandboxManifest(sandboxBridges(twoRows(), META)))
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
    const doc = sandboxManifestDocument(sandboxManifest(sandboxBridges(twoRows(), META)))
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

  it("reads its own edit document as the document it serves", () => {
    const live = sandboxManifest(sandboxBridges(twoRows(), META))
    expect(sandboxTuple(live, A("51")).token).toBe(A("5d"))
    expect(newestPortal(live)).toBe(L1("1"))
  })

  it("names the fee token's bridge by its underlying, past a Sky bridge paid in the fee token", () => {
    const [sky, dai] = sandboxBridges(twoRows(), META)
    const live = sandboxManifest([{ ...sky!, token: dai!.token }, dai!])
    expect(newestPortal(live)).toBe(L1("1"))
  })

  it("round-trips through the file it writes", () => {
    const dir = mkdtempSync(join(tmpdir(), "sandbox-manifest-"))
    const path = join(dir, "sandbox.json")
    const live = sandboxManifest(sandboxBridges(twoRows(), META))
    writeFileSync(path, JSON.stringify(sandboxManifestDocument(live)))
    expect(readSandboxManifest(path)).toEqual(live)
  })

  it("refuses bridges of one label that disagree on a deployment field", () => {
    const [sky, dai] = sandboxBridges(twoRows(), META)
    const live = sandboxManifest([{ ...sky!, forwardingTable: A("ff") }, dai!])
    expect(() => sandboxManifestDocument(live)).toThrow(/disagrees.*forwardingTable/)
  })

  it("refuses a feature that binds no bridge of the deployment, and a row listed twice", () => {
    const stray = twoRows()
    stray.features!.sky!.bridges.sUsds = "usdc"
    expect(() => sandboxBridges(stray, META)).toThrow(/binds usdc/)
    const twice = twoRows()
    twice.bridges![0]!.key = "dai"
    expect(() => sandboxBridges(twice, META)).toThrow(/row twice/)
  })

  it("keeps a sibling bridge on republish and takes the next label for a roll", () => {
    const live = sandboxManifest(sandboxBridges(twoRows(), META))
    const [sky] = sandboxBridges(twoRows(), { ...META, enclaveUrl: "http://x/rpc" })
    const republished = upsertDeployment(live, sky!)
    expect(republished.deployments.map((d) => d.portal)).toEqual([A("51"), L1("1")])
    expect(republished.deployments.map((d) => d.enclaveUrl)).toEqual([
      "http://x/rpc",
      "http://x/rpc",
    ])
    expect(republished.deployments.map((d) => d.deployedAt)).toEqual(
      live.deployments.map((d) => d.deployedAt),
    )
    expect(sandboxManifestDocument(republished).deployments[0]).toMatchObject({
      enclaveUrl: "http://x/rpc",
    })
    expect(nextSandboxLabel(live)).toBe("sandbox-1")
    const rolled = upsertDeployment(
      live,
      sandboxDeployment(outputs("2"), { ...META, label: nextSandboxLabel(live) }),
    )
    expect(newestPortal(sandboxManifestDocument(rolled))).toBe(L1("2"))
    expect(() =>
      upsertDeployment(
        live,
        sandboxDeployment({ ...outputs("3"), forwardingTable: A("fc") }, META),
      ),
    ).toThrow(/takes label sandbox/)
  })

  it("publishes the yield holdings, Sky's over its sUSDS bridge, and their multi_step executor", () => {
    const rows = twoRows()
    const VAULT = A("90")
    const VAULT_PORTAL = A("91")
    rows.bridges!.push({
      key: "svdai",
      token: VAULT,
      portal: VAULT_PORTAL,
      l2Token: L2("9"),
      depositSubsidy: A("92"),
      withdrawalSubsidy: A("93"),
      proverSubsidy: A("94"),
      plainWithdrawalExecutor: A("95"),
    })
    const contracts = {
      multiStepExecutor: A("81"),
      erc4626Adapter: A("82"),
      portalDepositAdapter: A("83"),
      skyConverterAdapter: A("84"),
    }
    rows.features!.multistep = { project: "multi_step", bridges: {}, contracts, variables: {} }
    const holding = (key: string, conversion: string) => ({
      project: "position",
      bridges: { main: "dai", position: key },
      contracts: {},
      variables: { conversion },
    })
    rows.features!["vault-svdai"] = holding("svdai", "None")
    rows.features!["vault-sky"] = holding("susds", "DaiUsds")
    const doc = sandboxManifestDocument(sandboxManifest(sandboxBridges(rows, META)))
    expect(doc.deployments[0]!.features).toEqual({
      "fea-sky-sandbox": {
        project: "sky",
        bridges: { sUsds: "brg-susds-sandbox", dai: "brg-dai-sandbox" },
        contracts: { skyWithdrawalExecutor: A("5e"), skyEscrowFactory: SKY_FACTORY },
      },
      "fea-multistep-sandbox": { project: "multi_step", bridges: {}, contracts, variables: {} },
      "fea-vault-svdai-sandbox": {
        project: "position",
        bridges: { main: "brg-dai-sandbox", position: "brg-svdai-sandbox" },
        contracts: {},
        variables: { conversion: "None" },
      },
      "fea-vault-sky-sandbox": {
        project: "position",
        bridges: { main: "brg-dai-sandbox", position: "brg-susds-sandbox" },
        contracts: {},
        variables: { conversion: "DaiUsds" },
      },
    })
    const { deployment } = pinnedOxideDeployment(doc, { portal: L1("1") })
    expect(multiStepFeature(deployment)).toEqual({
      executor: {
        id: "fea-multistep-sandbox",
        multiStepExecutor: A("81"),
        adapters: { erc4626: A("82"), portalDeposit: A("83"), skyConverter: A("84") },
      },
      rejected: [],
    })
    const { holdings, rejected } = holdingFeatures(deployment)
    expect(rejected).toEqual([])
    expect(holdings).toEqual([
      expect.objectContaining({
        id: "fea-vault-svdai-sandbox",
        kind: "yield",
        terms: "erc4626",
        conversion: "None",
        base: expect.objectContaining({ portal: L1("1") }),
        held: expect.objectContaining({ underlying: VAULT, portal: VAULT_PORTAL }),
      }),
      expect.objectContaining({
        id: "fea-vault-sky-sandbox",
        kind: "yield",
        terms: "erc4626",
        conversion: "DaiUsds",
        base: expect.objectContaining({ portal: L1("1") }),
        held: expect.objectContaining({ underlying: A("5d"), portal: A("51") }),
      }),
      // The escrow's own holding, on its rail; the engine's on the same shares supersedes it.
      expect.objectContaining({
        id: "fea-sky-sandbox",
        kind: "yield",
        rail: "skyEscrow",
        terms: "erc4626",
        conversion: "DaiUsds",
        escrow: { factory: SKY_FACTORY, withdrawalExecutor: A("5e") },
        held: expect.objectContaining({ underlying: A("5d"), portal: A("51") }),
      }),
    ])
  })

  it("publishes a fork's Maker PSM and Uniswap v3 adapters on the multi_step executor", () => {
    const rows = twoRows()
    rows.features!.multistep = {
      project: "multi_step",
      bridges: {},
      contracts: {
        multiStepExecutor: A("81"),
        erc4626Adapter: A("82"),
        portalDepositAdapter: A("83"),
        skyConverterAdapter: A("84"),
        makerPsmAdapter: A("85"),
        uniswapV3Adapter: A("86"),
      },
      variables: {},
    }
    const doc = sandboxManifestDocument(sandboxManifest(sandboxBridges(rows, META)))
    const { deployment } = pinnedOxideDeployment(doc, { portal: L1("1") })
    expect(multiStepFeature(deployment).executor?.adapters).toEqual({
      erc4626: A("82"),
      portalDeposit: A("83"),
      skyConverter: A("84"),
      makerPsm: A("85"),
      uniswapV3: A("86"),
    })
  })

  it("publishes feature variables and sets a feature on every bridge of its deployment", () => {
    const rows = twoRows()
    rows.features!.sky!.variables = { mode: "stake" }
    const live = sandboxManifest(sandboxBridges(rows, META))
    expect(sandboxManifestDocument(live).deployments[0]!.features).toMatchObject({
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
    const [deployment] = sandboxManifestDocument(moved).deployments
    expect(Object.keys(deployment!.features as object)).toEqual([
      "fea-sky-sandbox",
      "fea-migration-b-sandbox",
    ])
    expect(moved.deployments.map((d) => Object.keys(d.features as object).length)).toEqual([2, 2])
    const tuple = extractPinnedOxideEnvTuple(sandboxManifestDocument(moved), {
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
