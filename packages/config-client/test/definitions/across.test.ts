/** The Across feature's own rules. Mock addresses throughout. */
import { describe, expect, it } from "vitest"
import { acrossFeature, parseFeaturesDocument, parseServedFeatures } from "../../src/index.js"

const MOCK_TOKEN = `0x${"a1".repeat(20)}`
const MOCK_SPOKE_POOL = `0x${"a2".repeat(20)}`
const MOCK_HANDLER = `0x${"a3".repeat(20)}`

type Doc = Record<string, any>

function doc(): Doc {
  return {
    schemaVersion: "1",
    profileId: "mock-v1",
    network: "testnet",
    features: {
      across: {
        apiUrl: "https://across.mock.example",
        chains: [
          {
            chainId: 1001,
            name: "Mock chain",
            etaMinutes: 2,
            rpcUrl: "https://rpc.mock.example",
            contracts: [MOCK_SPOKE_POOL],
            in: [
              { symbol: "USDC", address: MOCK_TOKEN },
              { symbol: "ETH", native: true },
            ],
            out: [{ symbol: "USDC", address: MOCK_TOKEN }],
          },
        ],
      },
    },
  }
}

function changed(edit: (d: Doc) => void): Doc {
  const d = doc()
  edit(d)
  return d
}

describe("the across feature", () => {
  it("reads its chains and tokens", () => {
    const { across } = parseFeaturesDocument(doc()).features
    expect(across?.chains[0]?.out?.[0]?.symbol).toBe("USDC")
  })

  it("reads any asset out, the chain's gas token included, for a build to route or skip", () => {
    const out = [
      { symbol: "ETH", native: true },
      { symbol: "WBTC", address: MOCK_TOKEN },
    ]
    const d = changed((d) => (d.features.across.chains[0].out = out))
    expect(parseFeaturesDocument(d).features.across?.chains[0]?.out).toEqual(out)
    const served = parseServedFeatures(d, {
      expected: { profileId: "mock-v1", network: "testnet" },
    })
    expect(served.rejected).toEqual([])
    expect(served.features.across?.chains[0]?.out).toEqual(out)
  })

  it.each<[string, (d: Doc) => void, RegExp]>([
    [
      "the L1 as a bridge chain",
      (d) => (d.features.across.chains[0].chainId = 11155111),
      /L1 chain/,
    ],
    [
      "a chain twice",
      (d) => d.features.across.chains.push(structuredClone(d.features.across.chains[0])),
      /chain 1001 twice/,
    ],
    [
      "a token twice",
      (d) => d.features.across.chains[0].in.push({ symbol: "ETH", native: true }),
      /ETH twice/,
    ],
    ["an empty contracts list", (d) => (d.features.across.chains[0].contracts = []), /contracts/],
    [
      "a token naming both address and native",
      (d) => (d.features.across.chains[0].in[0].native = true),
      /exactly one of address and native/,
    ],
    [
      "a token naming neither address nor native",
      (d) => delete d.features.across.chains[0].in[0].address,
      /exactly one of address and native/,
    ],
    [
      "a token out naming neither address nor native",
      (d) => delete d.features.across.chains[0].out[0].address,
      /exactly one of address and native/,
    ],
    [
      "a label that is no symbol",
      (d) => (d.features.across.chains[0].out[0].label = "USDC e"),
      /label/,
    ],
    [
      "a key this build does not know on a token",
      (d) => (d.features.across.chains[0].in[0].mockAddedLater = 1),
      /mockAddedLater/,
    ],
  ])("refuses %s", (_, edit, message) => {
    expect(() => parseFeaturesDocument(changed(edit))).toThrow(message)
  })

  it.each<[string, number]>([
    ["an ERC-20", 0],
    ["the gas token", 1],
  ])("stays on when a served document adds a key to %s", (_, index) => {
    const d = changed((d) => (d.features.across.chains[0].in[index].mockAddedLater = 1))
    const served = parseServedFeatures(d, {
      expected: { profileId: "mock-v1", network: "testnet" },
    })
    expect(served.rejected).toEqual([])
    expect(served.features.across?.chains[0]?.in[index]).not.toHaveProperty("mockAddedLater")
  })
})

describe("what the across feature names on chains", () => {
  it("names a labeled token by its label, which is its symbol on the chain", () => {
    const d = changed((d) => {
      d.features.across.chains[0].in[0].label = "USDC.e"
      d.features.across.chains[0].out[0].label = "USDC.e"
    })
    const across = parseFeaturesDocument(d).features.across!
    expect(across.chains[0]?.in[0]).toMatchObject({ symbol: "USDC", label: "USDC.e" })
    expect(acrossFeature.onChain!(across).chains[0]?.tokens.map((t) => t.symbol)).toEqual([
      "USDC.e",
      "USDC.e",
    ])
  })

  it("is its L1 handler and SpokePool, and each chain's contracts and tokens both ways, without native ETH", () => {
    const d = changed((d) => {
      d.features.across.multicallHandler = MOCK_HANDLER
      d.features.across.spokePool = MOCK_SPOKE_POOL
    })
    const across = parseFeaturesDocument(d).features.across!
    expect(acrossFeature.onChain!(across)).toEqual({
      l1Contracts: [
        { path: ["multicallHandler"], address: MOCK_HANDLER },
        { path: ["spokePool"], address: MOCK_SPOKE_POOL },
      ],
      chains: [
        {
          path: ["chains", 0],
          chainId: 1001,
          rpcUrl: "https://rpc.mock.example",
          contracts: [{ path: ["chains", 0, "contracts", 0], address: MOCK_SPOKE_POOL }],
          tokens: [
            { path: ["chains", 0, "in", 0], address: MOCK_TOKEN, symbol: "USDC" },
            { path: ["chains", 0, "out", 0], address: MOCK_TOKEN, symbol: "USDC" },
          ],
        },
      ],
    })
  })
})
