// @vitest-environment node
/**
 * The deposit picker and the accepted-token list come from the pinned table's rows: a manifest with another bridge,
 * and a table that lists it, add a token with no wallet change. The manifest and the L1 behind these tests are
 * fixtures served over fetch, read through the real manifest parser, table reader and route rule.
 * A verified quote reads the verified factory's row, and the ceiling its portal's `MAX_PARTS` sets.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { decodeFunctionData, encodeFunctionResult, parseAbi, type Address, type Hex } from "viem"
import { foundry } from "viem/chains"
import { Network } from "@obsidion/core/constants"
import type { WebWalletConfig } from "../../../src/config/env"
import type { PageFacts } from "@obsidion/wallet-features/flows/pageChain"

const { testPageChain } = await import("../../support/pageChain")
const {
  loadDepositDisplayFacts,
  loadDepositTokens,
  recoveryProbeTokens,
  selectVerifiedRoutes,
  sipaFundingTokens,
} = await import("@obsidion/front-core")

const RPC_URL = "http://l1.test/"
const TABLE = `0x${"fb".repeat(20)}` as Address
const TEST = `0x${"7e".repeat(20)}` as Address
const USD2 = `0x${"5d".repeat(20)}` as Address
const TEST_PORTAL = `0x${"a1".repeat(20)}` as Address
const USD2_PORTAL = `0x${"b2".repeat(20)}` as Address
/** The verified factory: its row on the table has a sweep tip of its own. */
const VERIFIED_FACTORY = `0x${"f5".repeat(20)}` as Address
const VERIFIED_SWEEP_TIP = 5n
/** The most parts TEST's portal takes an authorized deposit in. */
const MAX_PARTS = 3n
const ERC20: Record<string, { symbol: string; decimals: number }> = {
  [TEST]: { symbol: "TEST", decimals: 18 },
  [USD2]: { symbol: "USD2", decimals: 6 },
}
const ROWS: Record<string, { portal: Address; sweepTip: bigint }> = {
  [TEST]: { portal: TEST_PORTAL, sweepTip: 3n },
  [USD2]: { portal: USD2_PORTAL, sweepTip: 7n },
}

const L1 = parseAbi([
  "function rowFor(address token, address sipaFactory) view returns (address, address, uint128, uint128)",
  "function TX_AMOUNT_CAP() view returns (uint256)",
  "function MAX_PARTS() view returns (uint256)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
])

const bridge = (key: string, token: Address, portal: Address, byte: string) => ({
  key,
  bridgeId: `brg-${key}`,
  token,
  underlying: token,
  portal,
  l2Token: `0x${byte.repeat(32)}`,
})

const manifest = (bridges: ReturnType<typeof bridge>[], extra: Record<string, unknown> = {}) => ({
  schemaVersion: "5",
  deployments: [
    {
      label: "sandbox",
      deployedAt: "2026-10-13T20:24:20.754Z",
      updatedAt: "2026-10-14T20:24:20.754Z",
      chainId: "31337",
      rollupVersion: "1",
      enclaveUrl: "https://enclave.example/rpc",
      forwardingTable: TABLE,
      depositSIPAFactory: `0x${"d1".repeat(20)}`,
      registrationSIPAFactory: `0x${"d2".repeat(20)}`,
      addPasskeySIPAFactory: `0x${"d3".repeat(20)}`,
      feeToken: TEST,
      ...extra,
      bridges,
    },
  ],
})

function answer(call: { to: Address; data: Hex }): Hex {
  const { functionName, args } = decodeFunctionData({ abi: L1, data: call.data })
  const to = call.to.toLowerCase()
  if (functionName === "rowFor") {
    const row = ROWS[(args[0] as string).toLowerCase()]
    if (!row || to !== TABLE) throw new Error(`no row for ${String(args[0])}`)
    const verified = (args[1] as string).toLowerCase() === VERIFIED_FACTORY
    return encodeFunctionResult({
      abi: L1,
      functionName,
      result: [
        row.portal,
        `0x${"be".repeat(20)}`,
        0n,
        verified ? VERIFIED_SWEEP_TIP : row.sweepTip,
      ],
    })
  }
  if (functionName === "TX_AMOUNT_CAP") {
    return encodeFunctionResult({ abi: L1, functionName, result: to === TEST_PORTAL ? 100n : 200n })
  }
  if (functionName === "MAX_PARTS")
    return encodeFunctionResult({ abi: L1, functionName, result: MAX_PARTS })
  const token = ERC20[to]
  if (!token) throw new Error(`no token at ${to}`)
  return functionName === "symbol"
    ? encodeFunctionResult({ abi: L1, functionName, result: token.symbol })
    : encodeFunctionResult({ abi: L1, functionName, result: token.decimals })
}

let served = 0
const originalFetch = globalThis.fetch

/** A profile pinned to `TEST_PORTAL` in a manifest of its own, served with the fixture L1. */
function serve(
  document: ReturnType<typeof manifest>,
  assets: { symbol: string; portal: string }[] = [],
): PageFacts {
  const manifestUrl = `https://oxide.test/${++served}.json`
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    if (url === manifestUrl) return Response.json(document)
    if (url !== RPC_URL) throw new Error(`unexpected fetch ${url}`)
    const body = JSON.parse(String(init?.body))
    const one = (request: { id: number; params: [{ to: Address; data: Hex }] }) => ({
      jsonrpc: "2.0",
      id: request.id,
      result: answer(request.params[0]),
    })
    return Response.json(Array.isArray(body) ? body.map(one) : one(body))
  }) as typeof fetch
  const config = {
    oxideProfile: { manifestUrl, portal: TEST_PORTAL },
    network: Network.SANDBOX,
    l1ChainId: 31337,
    l1Chain: foundry,
    l1RpcUrl: RPC_URL,
    assets,
  } as unknown as WebWalletConfig
  return { config, chain: testPageChain(config) }
}

const symbols = (tokens: { options: { symbol: string }[] }) => tokens.options.map((t) => t.symbol)

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe("loadDepositTokens", () => {
  it("lists the one row of a one-bridge table", async () => {
    const tokens = await loadDepositTokens(
      serve(manifest([bridge("test", TEST, TEST_PORTAL, "a1")])),
    )

    expect(symbols(tokens)).toEqual(["TEST"])
    expect(tokens.settlement.address).toBe(TEST)
  })

  it("lists a second row with no wallet change, in the picker and the accepted tokens", async () => {
    const two = serve(
      manifest([bridge("test", TEST, TEST_PORTAL, "a1"), bridge("usd2", USD2, USD2_PORTAL, "b2")]),
    )
    const tokens = await loadDepositTokens(two)

    expect(tokens.options.map((t) => [t.symbol, t.decimals, t.settlesIn, t.swapped])).toEqual([
      ["TEST", 18, TEST, false],
      ["USD2", 6, USD2, false],
    ])
    expect(tokens.offered).toEqual(tokens.options)
    expect((await sipaFundingTokens(two, TEST)).map((t) => t.address)).toEqual([TEST, USD2])
    // A registration settles on the fee token's row only.
    expect(symbols(await loadDepositTokens(two, "registration"))).toEqual(["TEST"])
  })

  it("offers a feature's product row on no deposit surface, but sweeps and recovers it", async () => {
    const sky = serve(
      manifest([bridge("usd2", USD2, USD2_PORTAL, "b2"), bridge("test", TEST, TEST_PORTAL, "a1")], {
        features: {
          "fea-sky": {
            project: "sky",
            bridges: { sUsds: "brg-usd2", dai: "brg-test" },
            contracts: {},
          },
        },
      }),
    )
    const tokens = await loadDepositTokens(sky)

    expect(symbols(tokens)).toEqual(["USD2", "TEST"])
    expect(tokens.offered.map((t) => t.symbol)).toEqual(["TEST"])
    // An asset entry for the product row does not put it on Main.
    const listed = await loadDepositTokens({
      ...sky,
      config: {
        ...sky.config,
        assets: [
          { symbol: "TEST", portal: TEST_PORTAL },
          { symbol: "USD2", portal: USD2_PORTAL },
        ],
      } as WebWalletConfig,
    })
    expect(listed.offered.map((t) => t.symbol)).toEqual(["TEST"])
    expect(tokens.settlement.symbol).toBe("TEST")
    expect((await sipaFundingTokens(sky, TEST)).map((t) => t.address)).toEqual([TEST, USD2])
    expect((await recoveryProbeTokens(sky, TEST)).map((t) => t.address)).toEqual([TEST, USD2])
  })

  it("probes the named token alone when the table cannot be read", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const document = manifest([bridge("usd2", USD2, USD2_PORTAL, "b2")])
    delete (document.deployments[0] as { forwardingTable?: string }).forwardingTable

    const probed = await recoveryProbeTokens(serve(document), USD2)
    expect(probed).toEqual([{ address: USD2, symbol: "", decimals: 6 }])
  })

  it("quotes each picked token on its own row", async () => {
    const page = serve(
      manifest([bridge("test", TEST, TEST_PORTAL, "a1"), bridge("usd2", USD2, USD2_PORTAL, "b2")]),
    )

    await expect(loadDepositDisplayFacts(page, { settlesIn: USD2 })).resolves.toEqual({
      fee: "0.000007",
      token: USD2,
      sweepFeeAtomic: 7n,
      txAmountCap: 200n,
    })
    await expect(loadDepositDisplayFacts(page)).resolves.toMatchObject({
      token: TEST,
      txAmountCap: 100n,
    })
  })

  it("takes only names and order from the profile's assets: they add and remove no token", async () => {
    const tokens = await loadDepositTokens(
      serve(
        manifest([
          bridge("test", TEST, TEST_PORTAL, "a1"),
          bridge("usd2", USD2, USD2_PORTAL, "b2"),
        ]),
        [
          { symbol: "Dollar Two", portal: USD2_PORTAL },
          { symbol: "GHOST", portal: `0x${"99".repeat(20)}` },
        ],
      ),
    )

    expect(symbols(tokens)).toEqual(["Dollar Two", "TEST"])
    expect(tokens.settlement.symbol).toBe("TEST")
    // TEST is the fee token's row: Main offers it though no asset names it.
    expect(tokens.offered).toEqual(tokens.options)
  })

  it("offers no row that the profile's assets leave out, but sweeps and recovers it", async () => {
    const page = serve(
      manifest([bridge("test", TEST, TEST_PORTAL, "a1"), bridge("usd2", USD2, USD2_PORTAL, "b2")]),
      [{ symbol: "TEST", portal: TEST_PORTAL }],
    )
    const tokens = await loadDepositTokens(page)

    expect(symbols(tokens)).toEqual(["TEST", "USD2"])
    expect(tokens.offered.map((t) => t.symbol)).toEqual(["TEST"])
    expect((await recoveryProbeTokens(page, TEST)).map((t) => t.address)).toEqual([TEST, USD2])
  })
})

describe("a verified quote", () => {
  /** TEST's bridge takes verified deposits up to `depositLimit`, through the verified factory. */
  const page = (depositLimit: string) =>
    serve(
      manifest(
        [
          {
            ...bridge("test", TEST, TEST_PORTAL, "a1"),
            verification: {
              depositAuth: `0x${"d4".repeat(32)}`,
              credentials: `0x${"c4".repeat(32)}`,
              policyId: 0,
              tier: 1,
              depositLimit,
            },
          } as ReturnType<typeof bridge>,
          bridge("usd2", USD2, USD2_PORTAL, "b2"),
        ],
        {
          features: {
            "fea-verified": {
              project: "verified",
              bridges: { dai: "brg-test" },
              contracts: {
                depositSIPAFactory: VERIFIED_FACTORY,
                depositSIPAFactoryImplementation: `0x${"f6".repeat(20)}`,
              },
            },
          },
        },
      ),
    )
  const routes = async (facts: PageFacts) => {
    const { deployment } = await facts.chain.oxideDeployment.read()
    return selectVerifiedRoutes(deployment, {
      oxide: { verified: "fea-verified" },
      domain: "zk.money",
    })!
  }

  it("prices the coin sent on the verified factory's row, its ceiling the portal's parts of the cap", async () => {
    const facts = page("1000")

    await expect(
      loadDepositDisplayFacts(facts, { settlesIn: TEST }, "deposit", await routes(facts)),
    ).resolves.toEqual({
      fee: "0.000000000000000005",
      token: TEST,
      sweepFeeAtomic: VERIFIED_SWEEP_TIP,
      txAmountCap: 100n,
      verifiedCeiling: MAX_PARTS * 100n,
    })
  })

  it("takes the verified limit as its ceiling where it is below the portal's parts", async () => {
    const facts = page("250")

    await expect(
      loadDepositDisplayFacts(facts, { settlesIn: TEST }, "deposit", await routes(facts)),
    ).resolves.toMatchObject({ verifiedCeiling: 250n })
  })

  it("refuses a coin other than the route's own", async () => {
    const facts = page("1000")

    await expect(
      loadDepositDisplayFacts(facts, { settlesIn: USD2 }, "deposit", await routes(facts)),
    ).rejects.toMatchObject({ code: "config.invalid" })
  })
})
