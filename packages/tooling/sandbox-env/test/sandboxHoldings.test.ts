import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { keccak256, type Address, type Hex } from "viem"
import {
  holdingCatalog,
  investCatalog,
  pinnedHoldings,
  pinnedOxideDeployment,
} from "@obsidion/core/oxide"
import { etherplanSource, featureContracts, publishBuild } from "../scripts/lib/etherplan.js"
import {
  MULTI_STEP_KEY,
  investId,
  investWordsKey,
  vaultBridges,
  vaultFeature,
  vaultFeatureKey,
} from "../scripts/lib/holdingFeatures.js"
import { forkSpotRefusal, pathPools, type ForkSpotRead } from "../scripts/lib/forkSpots.js"
import {
  isForkSpot,
  isSpotRow,
  isVaultRow,
  parseSandboxHoldings,
  readSandboxHoldings,
  type ForkSpot,
} from "../scripts/lib/sandboxHoldings.js"
import {
  ABSENT_EXTERNAL,
  MAINNET_MULTI_STEP_SEED,
  MULTI_STEP_EXTERNALS,
  SKY_DAI_USDS,
  externalVariables,
  mainnetExternals,
  seedExternals,
} from "../scripts/lib/sandboxMultiStep.js"
import {
  depositBridges,
  sandboxDeployment,
  sandboxInvestPortals,
  sandboxManifest,
  sandboxManifestDocument,
  type OxideSandboxOutputs,
} from "../scripts/sandboxManifest.js"
import { REPO_ROOT, SANDBOX_MANIFEST_PATH, investPathOf } from "../scripts/sandboxPaths.js"
import {
  DEFAULT_MANIFEST_PATH,
  SANDBOX_HOLDING_COPY_PATH,
  SANDBOX_INVEST_COPY_PATH,
  investPathOf as profileInvestPathOf,
} from "../../../backend/config-service/src/generateSandboxProfile.js"

const A = (n: string) => ("0x" + n.repeat(20)) as Address
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
const WBTC: Address = "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599"
const ETH_USD = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419"
const weth = {
  tag: "weth",
  name: "Wrapped Ether",
  kind: "spot",
  conversion: "UniswapV3",
  token: { address: WETH },
  price: { feed: ETH_USD },
  path: [{ fee: 500, token: WETH }],
} satisfies ForkSpot
const wbtc = {
  tag: "wbtc",
  name: "Wrapped Bitcoin",
  kind: "spot",
  conversion: "UniswapV3",
  token: { address: WBTC },
  price: { feed: "0xF4030086522a5bEEa4988F8cA5B36dbC97BeE88c" },
  path: [
    { fee: 500, token: WETH },
    { fee: 500, token: WBTC },
  ],
} satisfies ForkSpot
const L1 = (n: string) => "0x" + n.repeat(40)
const L2 = (n: string) => "0x" + n.repeat(64)

const SKY = {
  project: "sky",
  bridges: { sUsds: "susds", dai: "dai" },
  contracts: { skyWithdrawalExecutor: A("5e"), skyEscrowFactory: A("61") },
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
const meta = {
  deployedAtBlock: "7",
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

describe("holdings.json", () => {
  it("lists two mock vaults, sasset, and the USDC vault, weth and wbtc a fork alone has", () => {
    expect(readSandboxHoldings()).toEqual([
      { tag: "svdai", name: "Sandbox Vault", conversion: "None", vault: { mock: "svDAI" } },
      { tag: "svdai2", name: "Sandbox Vault Two", conversion: "None", vault: { mock: "svDAI2" } },
      {
        tag: "steakusdc",
        name: "Steakhouse Prime USDC",
        conversion: "Psm",
        vault: { address: "0xbeef088055857739C12CD3765F20b7679Def0f51" },
      },
      {
        tag: "sasset",
        name: "Sandbox Asset",
        kind: "spot",
        conversion: "DaiUsds",
        token: "usds",
        price: { mock: "1.00" },
      },
      weth,
      wbtc,
    ])
  })

  const svdai = { tag: "svdai", name: "Sandbox Vault", conversion: "None", vault: { mock: "s" } }
  const sasset = {
    tag: "sasset",
    name: "Sandbox Asset",
    kind: "spot",
    conversion: "DaiUsds",
    token: "usds",
    price: { mock: "1.37" },
  }
  it.each([
    ["not a list", {}, /expected a list/],
    ["a tag twice", [svdai, svdai], /lists a tag twice/],
    ["a tag that is no row key", [{ ...svdai, tag: "Sv_DAI" }], /tag Sv_DAI/],
    ["no name", [{ ...svdai, name: "" }], /name is missing/],
    ["a conversion it cannot deploy", [{ ...svdai, conversion: "DaiUsds" }], /conversion DaiUsds/],
    ["a mock that converts", [{ ...svdai, conversion: "Psm" }], /conversion None/],
    ["an address that is none", [{ ...svdai, vault: { address: "0x12" } }], /vault must be/],
    ["an unknown field", [{ ...svdai, riskText: "x" }], /unknown fields riskText/],
    ["two spot assets on USDS", [sasset, { ...sasset, tag: "s2" }], /two spot assets on one token/],
    [
      "two spot assets on one token, in any case",
      [weth, { ...weth, tag: "weth2", token: { address: WETH.toLowerCase() } }],
      /two spot assets on one token/,
    ],
  ])("refuses %s", (_, list, error) => {
    expect(() => parseSandboxHoldings(list, "holdings.json")).toThrow(error)
  })

  it("takes a spot asset of Sky's USDS at a mock price, and one on each mainnet token", () => {
    const spots = parseSandboxHoldings([svdai, sasset, weth, wbtc], "h").filter(isSpotRow)
    expect(spots).toEqual([sasset, weth, wbtc])
    expect(spots.filter(isForkSpot)).toEqual([weth, wbtc])
  })

  it.each([
    ["an unknown kind", { ...sasset, kind: "bond" }, /kind bond/],
    ["a vault's field", { ...sasset, vault: { mock: "s" } }, /unknown fields vault/],
    ["a conversion it cannot deploy", { ...sasset, conversion: "Psm" }, /conversion Psm/],
    ["a token other than USDS", { ...sasset, token: "base" }, /token must be/],
    ["a price that is no number", { ...sasset, price: { mock: "1.3.7" } }, /price must be/],
    ["a price past the feed's decimals", { ...sasset, price: { mock: "1.123456789" } }, /price/],
    ["a zero price", { ...sasset, price: { mock: "0.00" } }, /above zero/],
    ["a feed on a plain sandbox", { ...sasset, price: { feed: A("11") } }, /price must be/],
    ["a path on USDS", { ...sasset, path: weth.path }, /takes no path/],
    ["USDS bought on Uniswap", { ...weth, token: "usds" }, /token must be \{ address \}/],
    ["a mock price on Uniswap", { ...weth, price: { mock: "1.00" } }, /price must be \{ feed/],
    ["no path", { ...weth, path: [] }, /path must be 1 to 4 hops/],
    ["five hops", { ...weth, path: Array(5).fill(weth.path[0]) }, /path must be 1 to 4 hops/],
    ["a hop without a fee", { ...weth, path: [{ token: WETH }] }, /path must be/],
    ["a fee past 100%", { ...weth, path: [{ fee: 1_000_001, token: WETH }] }, /path must be/],
    ["a path to another token", { ...weth, path: wbtc.path }, /path must end at the token/],
  ])("refuses a spot asset with %s", (_, row, error) => {
    expect(() => parseSandboxHoldings([row], "holdings.json")).toThrow(error)
  })

  it("gives every spot asset it lists words in the sandbox profile", () => {
    const words = JSON.parse(readFileSync(SANDBOX_INVEST_COPY_PATH, "utf8")) as object
    const missing = readSandboxHoldings()
      .filter(isSpotRow)
      .map(({ tag }) => investWordsKey(tag))
      .filter((id) => !(id in words))
    expect(missing).toEqual([])
  })

  it("gives every vault it lists words in the sandbox profile, which refuses a holding without", () => {
    const words = JSON.parse(readFileSync(SANDBOX_HOLDING_COPY_PATH, "utf8")) as object
    const missing = readSandboxHoldings()
      .filter(isVaultRow)
      .map(({ tag }) => `fea-${vaultFeatureKey(tag)}`)
      .filter((id) => !(id in words))
    expect(missing).toEqual([])
  })

  it("takes a vault already on L1", () => {
    const vault = { ...svdai, vault: { address: A("11") } }
    expect(parseSandboxHoldings([vault], "h")).toEqual([vault])
  })
})

describe("a spot asset on a fork", () => {
  const USDC = mainnetExternals().usdc
  const fork: ForkSpotRead = {
    fork: true,
    bridged: false,
    stub: false,
    feed: { decimals: 8, answer: 196125175597n },
    missing: [],
  }

  it("swaps through each pool of its path, from USDC", () => {
    expect(pathPools(wbtc, USDC)).toEqual([
      { from: USDC, to: WETH, fee: 500 },
      { from: WETH, to: WBTC, fee: 500 },
    ])
  })

  it.each([
    ["deploys on a fork with each pool", fork, undefined],
    ["is refused off a fork", { ...fork, fork: false }, /needs a mainnet fork/],
    ["is refused on a token another bridge holds", { ...fork, bridged: true }, /one portal/],
    ["is refused where it names the etched $1 proxy", { ...fork, stub: true }, /\$1 stub/],
    [
      "is refused where its feed has no code",
      { ...fork, feed: undefined },
      /answers no latestRoundData/,
    ],
    [
      "is refused where its feed is no USD feed",
      { ...fork, feed: { decimals: 18, answer: 1n } },
      /in 18 decimals, not 8/,
    ],
    [
      "is refused where its feed answers zero",
      { ...fork, feed: { decimals: 8, answer: 0n } },
      /answers 0/,
    ],
    [
      "is refused without a pool of its path",
      { ...fork, missing: [{ from: WETH, to: WBTC, fee: 500 }] },
      new RegExp(`no pool ${WETH}/${WBTC} at fee 500`),
    ],
  ])("%s", (_, read, refusal) => {
    const reason = forkSpotRefusal(weth, read)
    if (refusal) expect(reason).toMatch(refusal)
    else expect(reason).toBeUndefined()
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

  it("binds Sky's DaiUsds only where the sandbox has one, which oxide leaves unset otherwise", async () => {
    const getCode = async () => CODE
    expect(await externalVariables({ getCode }, {})).not.toHaveProperty(`${SKY_DAI_USDS}Address`)
    expect(await externalVariables({ getCode }, { [SKY_DAI_USDS]: A("dd") })).toMatchObject({
      skyDaiUsdsAddress: A("dd"),
      skyDaiUsdsCodeHash: keccak256(CODE),
    })
  })

  it("binds mainnet's on a fork, and Sky's DaiUsds, as oxide's mainnet seed names them", () => {
    const externals = mainnetExternals()
    expect(Object.keys(externals)).toEqual([...MULTI_STEP_EXTERNALS])
    expect(Object.values(externals).every((address) => /^0x[0-9a-fA-F]{40}$/.test(address))).toBe(
      true,
    )
    expect(() => seedExternals({ variables: {} })).toThrow(/names no uniswapUniversalRouter/)
    const seed = JSON.parse(readFileSync(MAINNET_MULTI_STEP_SEED, "utf8")) as {
      variables: Record<string, unknown>
    }
    expect(seed.variables).toHaveProperty(`${SKY_DAI_USDS}Address`)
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
  const outputs: OxideSandboxOutputs = {
    bridgeKey: "dai",
    token: L1("2"),
    registry: L1("3"),
    accountMetadataRegistry: L1("f"),
    accountFactory: L1("4"),
    paymaster: L1("5"),
    sipaFactory: L1("6"),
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
  const doc = sandboxManifestDocument(sandboxManifest(sandboxDeployment(outputs, meta)))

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
    const manifest = sandboxManifestDocument(
      sandboxManifest([
        ...sandboxDeployment(outputs, meta),
        ...sandboxDeployment(rolled, { ...meta, label: "sandbox-2" }),
      ]),
    )
    expect(vaultBridges(manifest, "svdai", L1("c"))).toMatchObject({
      id: "fea-vault-svdai-sandbox",
      base: { id: "brg-dai-sandbox" },
      held: { id: "brg-svdai-sandbox" },
    })
  })
})

describe("a deployment with a spot asset", () => {
  const MULTI_STEP = {
    project: MULTI_STEP_KEY,
    bridges: {},
    contracts: {
      multiStepExecutor: A("70"),
      erc4626Adapter: A("71"),
      portalDepositAdapter: A("72"),
      skyConverterAdapter: A("73"),
      makerPsmAdapter: A("74"),
      uniswapV3Adapter: A("75"),
    },
  }
  const outputs: OxideSandboxOutputs = {
    bridgeKey: "dai",
    token: A("2d"),
    registry: L1("3"),
    accountMetadataRegistry: L1("f"),
    accountFactory: L1("4"),
    paymaster: L1("5"),
    sipaFactory: L1("6"),
    sipaResolver: L1("e"),
    resolverProofVerifier: L1("8"),
    portal: A("21"),
    forwardingTable: L1("b"),
    feeToken: A("2d"),
    depositSubsidy: A("22"),
    withdrawalSubsidy: A("23"),
    proverSubsidy: A("24"),
    plainWithdrawalExecutor: A("25"),
    operationExecutor: L1("1"),
    l2Token: L2("2"),
    l2Broadcaster: L2("b"),
    rollupVersion: "7",
    bridges: [
      bridge("susds", "5"),
      bridge("svdai", "8"),
      bridge("sasset", "9"),
      { ...bridge("weth", "a"), token: WETH },
    ],
    features: {
      sky: SKY,
      [MULTI_STEP_KEY]: MULTI_STEP,
      [vaultFeatureKey("svdai")]: vaultFeature({ base: "dai", held: "svdai", conversion: "None" }),
    },
    invest: [
      { key: "sasset", conversion: "DaiUsds", feed: A("f1") },
      { key: "weth", conversion: "UniswapV3", feed: A("f2"), path: weth.path },
    ],
  }
  const doc = sandboxManifestDocument(sandboxManifest(sandboxDeployment(outputs, meta)))
  const pinned = pinnedOxideDeployment(doc, { portal: A("21") })
  const invest = sandboxInvestPortals(outputs)

  it("names each asset as portals.invest does, bought from the fee token's bridge", () => {
    expect(invest).toEqual([
      {
        id: investId("sasset", "sandbox"),
        portal: A("91"),
        base: A("21"),
        conversion: "DaiUsds",
        price: { kind: "chainlink", feed: A("f1") },
      },
      {
        id: investId("weth", "sandbox"),
        portal: A("a1"),
        base: A("21"),
        conversion: "UniswapV3",
        price: { kind: "chainlink", feed: A("f2") },
        path: weth.path,
      },
    ])
    expect(() => sandboxInvestPortals({ ...outputs, bridges: [] })).toThrow(/sasset is no bridge/)
  })

  it("reads as spot assets on the executor, converting through Sky's DaiUsds or Uniswap", () => {
    const read = pinnedHoldings(pinned, [], invest)
    expect(read.rejected).toEqual([])
    expect(
      investCatalog(
        read,
        invest.map(({ id }) => id),
      ).holdings,
    ).toMatchObject([
      { kind: "spot", conversion: "DaiUsds", executor: { address: A("70") } },
      { kind: "spot", conversion: "UniswapV3", spot: { path: weth.path } },
    ])
  })

  it("writes its assets where the profile generator reads them", () => {
    expect(investPathOf(SANDBOX_MANIFEST_PATH)).toBe(profileInvestPathOf(DEFAULT_MANIFEST_PATH))
  })

  it("offers no SIPA deposit into an asset's bridge", () => {
    expect(depositBridges(outputs).map(({ key }) => key)).toEqual(["susds", "svdai", "dai"])
  })
})
