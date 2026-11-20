// @vitest-environment node
// The landing's live Savings rate: the highest share price growth of the vaults the profile lists,
// each read over L1 once per page.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { RATE_WINDOW_BLOCKS, yearlyRate } from "@obsidion/front-core"
import { encodeAbiParameters, toFunctionSelector, toHex } from "viem"
import { withMulticall } from "../../../src/dev/fakeL1Rpc"
import { PORTAL } from "../../fixtures/sandboxProfile"
import { createPageChain } from "../../../src/app/pageChain"
import { landingRate } from "../../../src/features/savings/landingRate"
import { sandboxConfig } from "../../support/seedBootConfig"
import { testChain, testQuery } from "../../support/query"

const MANIFEST_URL = "http://profile-oxide.test/sandbox.json"
const L1_URL = "http://profile-l1.test"
const SKY_PORTAL = `0x${"bb".repeat(20)}`
const HEAD = 2n * RATE_WINDOW_BLOCKS
/** What one share redeems for now, and a window before the head. */
const PRICE_NOW = 1_050_000_000_000_000_000n
const PRICE_THEN = 1_049_000_000_000_000_000n
const DECIMALS = toFunctionSelector("decimals()")
const ASSET = toFunctionSelector("asset()")
const SYMBOL = toFunctionSelector("symbol()")
const USDS = `0x${"d3".repeat(20)}` as const
const CONVERT = toFunctionSelector("convertToAssets(uint256)")
const uint = (value: bigint | number) => encodeAbiParameters([{ type: "uint256" }], [BigInt(value)])
/** A vault that earns more than Sky, and one whose every read fails. */
const STEAK = `0x${"d4".repeat(20)}`
const STEAK_THEN = 1_045_000_000_000_000_000n
const BROKEN = `0x${"d5".repeat(20)}`
const SKY_ID = "fea-sky-sandbox"
const STEAK_ID = "fea-vault-steak"
const BROKEN_ID = "fea-vault-broken"

const bridge = (key: string, token: string, portal: string, byte: string) => ({
  key,
  bridgeId: `brg-${key}-sandbox`,
  token,
  portal,
  l2Token: `0x${byte.repeat(32)}`,
  plainWithdrawalExecutor: `0x${byte.repeat(20)}`,
})

/** Each vault's feature, on the deployment's executor. */
const vault = (key: string) => ({
  project: "position",
  bridges: { main: "brg-dai-sandbox", position: `brg-${key}-sandbox` },
  contracts: {},
  variables: { conversion: "None" },
})
const VAULT_FEATURES = {
  "fea-multistep-sandbox": {
    project: "multistep",
    bridges: {},
    contracts: {
      multiStepExecutor: `0x${"e8".repeat(20)}`,
      portalDepositAdapter: `0x${"e9".repeat(20)}`,
      erc4626Adapter: `0x${"ea".repeat(20)}`,
    },
  },
  [STEAK_ID]: vault("steak"),
  [BROKEN_ID]: vault("broken"),
}

const manifest = (sky: boolean, vaults: boolean) => ({
  schemaVersion: "5",
  deployments: [
    {
      label: "sandbox",
      deployedAt: "2026-10-20T00:00:00.000Z",
      updatedAt: "2026-10-20T00:00:00.000Z",
      chainId: "31337",
      rollupVersion: "1821665230",
      enclaveUrl: "http://localhost:5071/rpc",
      ...(sky || vaults
        ? {
            features: {
              ...(sky
                ? {
                    [SKY_ID]: {
                      project: "sky",
                      bridges: { sUsds: "brg-susds-sandbox", dai: "brg-dai-sandbox" },
                      contracts: {
                        skyWithdrawalExecutor: `0x${"e5".repeat(20)}`,
                        skyEscrowFactory: `0x${"fa".repeat(20)}`,
                      },
                    },
                  }
                : {}),
              ...(vaults ? VAULT_FEATURES : {}),
            },
          }
        : {}),
      bridges: [
        bridge("susds", `0x${"d2".repeat(20)}`, SKY_PORTAL, "b2"),
        bridge("dai", `0x${"d1".repeat(20)}`, PORTAL, "a1"),
        ...(vaults
          ? [
              bridge("steak", STEAK, `0x${"c4".repeat(20)}`, "b4"),
              bridge("broken", BROKEN, `0x${"c5".repeat(20)}`, "b5"),
            ]
          : []),
      ],
    },
  ],
})

type Call = { id: number; method: string; params: [{ to: string; data: string }, string?] }
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })

let sky: boolean
let vaults: boolean
let calls: string[]
let config: Awaited<ReturnType<typeof sandboxConfig>>
/** Whether the L1 node refuses every read, and how many it was asked. */
let l1Down: boolean
let l1Asked: number

/**
 * An L1 node's answer to each read: the head, and each vault's decimals, asset, the asset's symbol
 * and share price. Every read of the broken vault reverts.
 */
const read = withMulticall(
  async (method, params) => {
    if (method === "eth_blockNumber") return toHex(HEAD)
    if (method !== "eth_call") throw new Error(`unexpected L1 method: ${method}`)
    const [{ data, to }, block] = params as Call["params"]
    if (to.toLowerCase() === BROKEN)
      throw Object.assign(new Error("execution reverted"), { data: "0x" })
    if (data.startsWith(DECIMALS)) return uint(18)
    if (data.startsWith(ASSET)) return encodeAbiParameters([{ type: "address" }], [USDS])
    if (data.startsWith(SYMBOL)) return encodeAbiParameters([{ type: "string" }], ["USDS"])
    if (!data.startsWith(CONVERT)) throw new Error(`unexpected read: ${data}`)
    const pinned = block !== undefined && block !== "latest"
    const then = to.toLowerCase() === STEAK ? STEAK_THEN : PRICE_THEN
    return uint(pinned ? then : PRICE_NOW)
  },
  () => true,
)

async function answer({ id, method, params }: Call) {
  calls.push(method)
  return { jsonrpc: "2.0", id, result: await read(method, params) }
}

beforeEach(async () => {
  sky = true
  vaults = false
  calls = []
  l1Down = false
  l1Asked = 0
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === MANIFEST_URL) return json(manifest(sky, vaults))
    if (String(url).replace(/\/$/, "") !== L1_URL) throw new Error(`unexpected fetch: ${url}`)
    l1Asked++
    if (l1Down) throw new Error("offline")
    const body = JSON.parse(String(init?.body)) as Call | Call[]
    return json(Array.isArray(body) ? await Promise.all(body.map(answer)) : await answer(body))
  })
  config = await sandboxConfig()
})
afterEach(() => vi.unstubAllGlobals())

/** A page over the sandbox config, or one that lists `holdings`, with chain reads of its own. */
const page = (holdings?: string[]) => {
  const listing = holdings ? { ...config, holdings } : config
  return { config: listing, chain: createPageChain(listing, testChain()) }
}

describe("landingRate", () => {
  it("reads the rate once per page, however often it is asked", async () => {
    const rate = landingRate(testQuery(), page())
    await rate.read()
    const asked = calls.length
    await rate.read()
    expect(asked).toBeGreaterThan(0)
    expect(calls).toHaveLength(asked)
  })

  it("settles with the vault's yearly rate, or with none when the read fails", async () => {
    await expect(landingRate(testQuery(), page()).read()).resolves.toEqual({
      rate: yearlyRate(PRICE_NOW, PRICE_THEN),
    })
    l1Down = true
    l1Asked = 0
    await expect(landingRate(testQuery(), page()).read()).resolves.toEqual({ rate: undefined })
    expect(l1Asked).toBeGreaterThan(0)
  })

  it("headlines the highest rate the listed holdings read, past one whose read fails", async () => {
    vaults = true
    await expect(
      landingRate(testQuery(), page([SKY_ID, BROKEN_ID, STEAK_ID])).read(),
    ).resolves.toEqual({ rate: yearlyRate(PRICE_NOW, STEAK_THEN) })
  })

  it("is nothing, with no L1 read, where the deployment names no Sky savings", async () => {
    sky = false
    await expect(landingRate(testQuery(), page()).read()).resolves.toEqual({ rate: undefined })
    expect(calls).toEqual([])
  })
})
