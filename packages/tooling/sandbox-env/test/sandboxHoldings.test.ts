import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { keccak256, type Address, type Hex } from "viem"
import * as artifacts from "@obsidion/l1-contracts/artifacts.js"
import { holdingCatalog, pinnedHoldings, pinnedOxideDeployment } from "@obsidion/core/oxide"
import { etherplanSource, featureContracts, publishBuild } from "../scripts/lib/etherplan.js"
import {
  MULTI_STEP_KEY,
  vaultBridges,
  vaultFeature,
  vaultFeatureKey,
} from "../scripts/lib/holdingFeatures.js"
import { parseSandboxVaults, readSandboxVaults } from "../scripts/lib/sandboxHoldings.js"
import {
  ABSENT_EXTERNAL,
  MULTI_STEP_CONTRACTS,
  MULTI_STEP_EXTERNALS,
  externalVariables,
  liveContracts,
  mainnetExternals,
  seedExternals,
} from "../scripts/lib/sandboxMultiStep.js"
import {
  sandboxDeployment,
  sandboxManifest,
  type OxideSandboxOutputs,
} from "../scripts/sandboxManifest.js"
import { REPO_ROOT } from "../scripts/sandboxPaths.js"
import { SANDBOX_HOLDING_COPY_PATH } from "../../../backend/config-service/src/generateSandboxProfile.js"

const A = (n: string) => ("0x" + n.repeat(20)) as Address
const L1 = (n: string) => "0x" + n.repeat(40)
const L2 = (n: string) => "0x" + n.repeat(64)

describe("holdings.json", () => {
  const svdai = { tag: "svdai", name: "Sandbox Vault", conversion: "None", vault: { mock: "s" } }
  it.each([
    ["not a list", {}, /expected a list/],
    ["a tag twice", [svdai, svdai], /lists a tag twice/],
    ["a tag that is no row key", [{ ...svdai, tag: "Sv_DAI" }], /tag Sv_DAI/],
    ["no name", [{ ...svdai, name: "" }], /name is missing/],
    ["a conversion it cannot deploy", [{ ...svdai, conversion: "DaiUsds" }], /conversion DaiUsds/],
    ["a mock that converts", [{ ...svdai, conversion: "Psm" }], /conversion None/],
    ["an address that is none", [{ ...svdai, vault: { address: "0x12" } }], /vault must be/],
    ["an unknown field", [{ ...svdai, riskText: "x" }], /unknown fields riskText/],
  ])("refuses %s", (_, list, error) => {
    expect(() => parseSandboxVaults(list, "holdings.json")).toThrow(error)
  })

  it("gives every vault it lists words in the sandbox profile, which refuses a holding without", () => {
    const words = JSON.parse(readFileSync(SANDBOX_HOLDING_COPY_PATH, "utf8")) as object
    const missing = readSandboxVaults()
      .map(({ tag }) => `fea-${vaultFeatureKey(tag)}`)
      .filter((id) => !(id in words))
    expect(missing).toEqual([])
  })

  it("takes a vault already on L1", () => {
    const vault = { ...svdai, vault: { address: A("11") } }
    expect(parseSandboxVaults([vault], "h")).toEqual([vault])
  })
})

describe("the multistep feature's externals", () => {
  const CODE: Hex = "0x6001"
  it("binds each the sandbox lacks to the CREATE2 factory, with the code hash of what it binds", async () => {
    const usdc = A("cc")
    const variables = await externalVariables({ getCode: async () => CODE }, { usdc })
    expect(Object.keys(variables)).toHaveLength(MULTI_STEP_EXTERNALS.length * 2)
    expect(variables).toMatchObject({
      usdcAddress: usdc,
      usdcCodeHash: keccak256(CODE),
      wethAddress: ABSENT_EXTERNAL,
      wethCodeHash: keccak256(CODE),
    })
  })

  it("binds mainnet's on a fork, as oxide's mainnet seed names them", () => {
    const externals = mainnetExternals()
    expect(Object.keys(externals)).toEqual([...MULTI_STEP_EXTERNALS])
    expect(Object.values(externals).every((address) => /^0x[0-9a-fA-F]{40}$/.test(address))).toBe(
      true,
    )
    expect(() => seedExternals({ variables: {} })).toThrow(/names no uniswapUniversalRouter/)
  })

  it("lists no adapter bound to the CREATE2 factory, so the wallet never routes through one", () => {
    const contracts = {
      multiStepExecutor: A("70"),
      makerPsmAdapter: A("71"),
      uniswapV3Adapter: A("72"),
      wethAdapter: A("73"),
    }
    const absent = { uniswapUniversalRouterAddress: ABSENT_EXTERNAL, wethAddress: ABSENT_EXTERNAL }
    expect(liveContracts(contracts, absent)).toEqual({
      multiStepExecutor: A("70"),
      makerPsmAdapter: A("71"),
    })
    const fork = { uniswapUniversalRouterAddress: A("e1"), wethAddress: A("e2") }
    expect(liveContracts(contracts, fork)).toEqual(contracts)
  })

  it("refuses an external with no code, which Etherplan would refuse after deploying the rest", async () => {
    const getCode = async ({ address }: { address: Address }) =>
      address === A("cc") ? undefined : CODE
    await expect(externalVariables({ getCode }, { usdc: A("cc") })).rejects.toThrow(
      /usdc .* has no code/,
    )
  })
})

describe("Etherplan", () => {
  it("is taken at the commit oxide's lockfile pins", () => {
    const lock = readFileSync(join(REPO_ROOT, "vendor/oxide/yarn.lock"), "utf8")
    expect(etherplanSource(lock)).toEqual({
      repo: "https://github.com/aztec-labs-eng/etherplan.git",
      commit: expect.stringMatching(/^[0-9a-f]{40}$/),
    })
    expect(() => etherplanSource("")).toThrow(/no etherplan commit/)
  })

  it("keeps the build another deploy finished first, which that deploy may be running", () => {
    const root = mkdtempSync(join(tmpdir(), "etherplan-"))
    const built = (name: string) => {
      const dir = join(root, name)
      mkdirSync(join(dir, "dist"), { recursive: true })
      writeFileSync(join(dir, "dist/cli.js"), name)
      return dir
    }
    const cache = join(root, "commit")
    publishBuild(built("first"), cache)
    publishBuild(built("second"), cache)
    expect(readFileSync(join(cache, "dist/cli.js"), "utf8")).toBe("first")
  })

  it("names each contract of its output by its id, past its externals", () => {
    expect(
      featureContracts({
        addresses: { "contract:multiStepExecutor": A("11"), "external:weth": A("22") },
      }),
    ).toEqual({ multiStepExecutor: A("11") })
    expect(() => featureContracts({})).toThrow(/no addresses/)
  })
})

describe("a deployment with a vault", () => {
  const SKY = {
    project: "sky",
    bridges: { sUsds: "susds", dai: "dai" },
    contracts: { skyWithdrawalExecutor: A("5e"), skyEscrowFactory: A("61") },
  }
  const MULTI_STEP = {
    project: MULTI_STEP_KEY,
    bridges: {},
    contracts: {
      multiStepExecutor: A("70"),
      erc4626Adapter: A("71"),
      portalDepositAdapter: A("72"),
    },
    variables: { wethAddress: ABSENT_EXTERNAL },
  }
  const bridge = (key: string, n: string) => ({
    key,
    token: A(`${n}d`),
    portal: A(`${n}1`),
    l2Token: L2(n),
    depositSubsidy: A(`${n}2`),
    withdrawalSubsidy: A(`${n}3`),
    proverSubsidy: A(`${n}4`),
    plainWithdrawalExecutor: A(`${n}5`),
  })
  const outputs: OxideSandboxOutputs = {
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
    portal: L1("1"),
    forwardingTable: L1("b"),
    feeToken: L1("2"),
    depositSubsidy: L1("9"),
    withdrawalSubsidy: L1("b"),
    proverSubsidy: L1("a"),
    plainWithdrawalExecutor: L1("7"),
    operationExecutor: L1("1"),
    l2Token: L2("1"),
    l2Broadcaster: L2("b"),
    rollupVersion: "7",
    bridges: [bridge("susds", "5"), bridge("svdai", "8")],
    features: {
      sky: SKY,
      [MULTI_STEP_KEY]: MULTI_STEP,
      [vaultFeatureKey("svdai")]: vaultFeature({ base: "dai", held: "svdai", conversion: "None" }),
    },
  }
  const meta = {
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
    feeJar: L1("f"),
  }
  const doc = sandboxManifest([sandboxDeployment(outputs, meta)])

  it("reads as a vault on the executor, beside Sky, which alone a profile without a list shows", () => {
    const { deployment, pinned } = pinnedOxideDeployment(doc, { portal: L1("1") })
    const holdings = pinnedHoldings({ deployment, pinned })
    expect(holdings.rejected).toEqual([])
    expect(holdings.holdings.find(({ id }) => id === "fea-vault-svdai-sandbox")).toMatchObject({
      rail: "executor",
      conversion: "None",
      base: { id: "brg-dai-sandbox" },
      held: { id: "brg-svdai-sandbox" },
      executor: { id: "fea-multistep-sandbox", address: A("70") },
    })
    expect(holdingCatalog(holdings, undefined).holdings.map(({ id }) => id)).toEqual([
      "fea-sky-sandbox",
    ])
  })

  it("keeps its vault found after a portal roll pins a deployment without one", () => {
    // A roll appends a deployment under a new label, with no vault, and pins it.
    const rolled = { ...outputs, portal: L1("c"), l2Token: L2("c"), bridges: [], features: {} }
    const manifest = sandboxManifest([
      sandboxDeployment(outputs, meta),
      sandboxDeployment(rolled, { ...meta, label: "sandbox-2" }),
    ])
    expect(vaultBridges(manifest, "svdai", L1("c"))).toMatchObject({
      id: "fea-vault-svdai-sandbox",
      base: { id: "brg-dai-sandbox" },
      held: { id: "brg-svdai-sandbox" },
    })
  })
})

/** Etherplan and the E2E world each deploy the executor: a contract or an argument must not differ. */
describe("MULTI_STEP_CONTRACTS", () => {
  it("lists the multistep project's contracts, in its constructor arguments' order", () => {
    const project = readFileSync(
      join(
        REPO_ROOT,
        "packages/tooling/l1-deployer/etherplan/modules/features/multistep/main.ethp",
      ),
      "utf8",
    )
    const listed = [...project.matchAll(/^resource "contract" "(\w+)" \{\n(.*?)^\}/gms)].map(
      ([, id, body = ""]) => {
        const name = /^ {2}name = "(\w+)"$/m.exec(body)?.[1]
        const args = /^ {2}args = \[(.*)\]$/m.exec(body)?.[1]
        return {
          id,
          bytecode: (artifacts as Record<string, unknown>)[`${name}Bytecode`],
          args: args?.split(", ").filter(Boolean),
        }
      },
    )
    const deployed = Object.entries(MULTI_STEP_CONTRACTS).map(([id, { bytecode, binds }]) => ({
      id,
      bytecode,
      args: binds.map((external) => `externals.${external}.address`),
    }))
    const byId = (a: { id?: string }, b: { id?: string }) => a.id!.localeCompare(b.id!)
    expect(deployed.sort(byId)).toEqual(listed.sort(byId))
  })
})
