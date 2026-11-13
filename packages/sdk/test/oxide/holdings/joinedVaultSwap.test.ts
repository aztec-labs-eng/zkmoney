import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { UniswapV3AdapterAbi } from "@oxide/l1-contracts/artifacts.js"
import type { ExecutorHolding, SpotHolding, SwapHop } from "@obsidion/core/oxide"
import {
  HttpRequestError,
  RawContractError,
  concatHex,
  decodeFunctionData,
  getAddress,
  hexToNumber,
  numberToHex,
  parseGwei,
  size,
  sliceHex,
} from "viem"
import type { Address, Hex, PublicClient, StateOverride } from "viem"
import { mappingSlot } from "../../../src/oxide/escrow/swapOnWithdrawSimulator.js"
import { HOLDING_ADAPTERS } from "../../../src/oxide/holdings/adapters.js"
import { PSM_MAINNET } from "../../../src/oxide/holdings/conversions/psm.js"
import { readHoldingRoute } from "../../../src/oxide/holdings/holdingDeployment.js"
import { MOVE_RECOVERY_CHUNKS } from "../../../src/oxide/holdings/moveRoute.js"
import { quoteVaultSwap } from "../../../src/oxide/holdings/vaultSwapQuote.js"
import {
  buildVaultSwap,
  compileVaultSwap,
  vaultSwapPaths,
} from "../../../src/oxide/holdings/vaultSwapRoute.js"
import { encodeWithdrawalMemo } from "../../../src/services/withdrawal/withdrawalMemo.js"
import {
  DAI,
  ERC4626_ADAPTER,
  PORTAL_DEPOSIT_ADAPTER,
  UNISWAP_V3_ADAPTER,
  USDC,
  USDS,
  VAULT,
  WETH,
  spotHolding,
  vaultHolding,
} from "./holdingFixtures.js"

const address = (n: number): Address => getAddress(`0x${n.toString(16).padStart(40, "0")}`)
const WBTC = address(0xb7c)
const ETH_FEED = address(0xfe1)
const BTC_FEED = address(0xfe2)
const USDS_VAULT = address(0x7a05)
const PSM = getAddress(PSM_MAINNET.litePsm)
const NOW = 1_800_000_000n
const BALANCE_SLOT = 0n
const ONE = 10n ** 18n
const MEMO = encodeWithdrawalMemo({ vaultMove: { nonce: `0x${"02".repeat(32)}` } })

const DECIMALS: Record<Address, number> = { [DAI]: 18, [USDC]: 6, [WETH]: 18, [WBTC]: 8 }
/** USD per whole token, 18 decimals. */
const USD: Record<Address, bigint> = {
  [DAI]: ONE,
  [USDC]: ONE,
  [WETH]: 3_000n * ONE,
  [WBTC]: 60_000n * ONE,
}

const spot = (token: Address, path: SwapHop[], over: Partial<SpotHolding["spot"]> = {}) => {
  const held = spotHolding("UniswapV3", token, {
    price: { kind: "chainlink", feed: token === WBTC ? BTC_FEED : ETH_FEED },
    path,
    maxSlippageBps: 200,
    ...over,
  })
  return {
    ...held,
    held: { ...held.held, portal: address(0x9000 + Number(BigInt(token) % 4096n)) },
  }
}
const wethSpot = (over?: Partial<SpotHolding["spot"]>) =>
  spot(WETH, [{ fee: 500, token: WETH }], over)
const wbtcSpot = (over?: Partial<SpotHolding["spot"]>) =>
  spot(
    WBTC,
    [
      { fee: 500, token: WETH },
      { fee: 500, token: WBTC },
    ],
    over,
  )
/** A vault of USDC, as steakUSDC is. */
const usdcVault = (): ExecutorHolding => vaultHolding("Psm")
/** A vault of USDS, reached through Sky's converter. */
const usdsVault = (): ExecutorHolding => {
  const held = vaultHolding("DaiUsds")
  return {
    ...held,
    held: { ...held.held, underlying: USDS_VAULT, token: USDS_VAULT, portal: address(0x9077) },
  }
}

/** The tokens a packed Uniswap V3 path runs through, and its fees. */
function unpack(path: Hex) {
  const tokens = [sliceHex(path, 0, 20)]
  const fees: number[] = []
  for (let at = 20; at < size(path); at += 23) {
    fees.push(hexToNumber(sliceHex(path, at, at + 3)))
    tokens.push(sliceHex(path, at + 3, at + 23))
  }
  return { tokens: tokens.map((token) => getAddress(token)), fees }
}

/**
 * Mainnet with a USDC vault at one share per USDC, the feeds at $3,000 and $60,000, and pools that
 * pay the feeds' cross price less each pool's fee, times `poolBps`. The executor's gas grows with
 * the route's calldata.
 */
function fakeChain(
  poolBps = 10_000n,
  { revertsOn = [] as Hex[], unreachableOn = [] as Hex[] } = {},
) {
  const runs = (on: Hex[]) => (data: Hex) =>
    on.some((path) => data.toLowerCase().includes(path.slice(2).toLowerCase()))
  const [reverts, unreachable] = [runs(revertsOn), runs(unreachableOn)]
  // As viem reports a call the node ran and that reverted.
  const failure = { status: "failure", error: new RawContractError({ data: "0xdeadbeef" }) }
  const routes: Hex[] = []
  const readContract = async ({
    address: at,
    functionName,
    args = [],
    stateOverride,
  }: {
    address: Address
    functionName: string
    args?: readonly unknown[]
    stateOverride?: StateOverride
  }) => {
    at = getAddress(at)
    if (at === PSM) return { dai: DAI, gem: USDC, to18ConversionFactor: 10n ** 12n }[functionName]
    const [arg] = args as [bigint & Address]
    switch (functionName) {
      case "asset":
        return { [VAULT]: USDC, [USDS_VAULT]: USDS }[at]
      case "DAI":
        return DAI
      case "USDS":
        return USDS
      case "decimals":
        return at === ETH_FEED || at === BTC_FEED ? 8 : at === VAULT ? 6 : DECIMALS[at] ?? 18
      case "latestRoundData":
        return [1n, ((at === BTC_FEED ? USD[WBTC] : USD[WETH]) / ONE) * 10n ** 8n, 0n, NOW, 1n]
      case "balanceOf": {
        const hit = stateOverride?.[0]?.stateDiff?.find(
          (entry) => entry.slot === mappingSlot(arg, BALANCE_SLOT),
        )
        return hit ? BigInt(hit.value) : 0n
      }
      case "previewDeposit":
      case "previewRedeem":
      case "convertToAssets":
        return arg
      default:
        throw new Error(`unexpected ${functionName} on ${at}`)
    }
  }
  const swap = (path: Hex, amount: bigint) => {
    const { tokens, fees } = unpack(path)
    const [tokenIn, tokenOut] = [tokens[0]!, tokens.at(-1)!]
    const worth =
      (amount * USD[tokenIn]! * 10n ** BigInt(DECIMALS[tokenOut]!)) /
      (10n ** BigInt(DECIMALS[tokenIn]!) * USD[tokenOut]!)
    const kept = fees.reduce((out, fee) => (out * (1_000_000n - BigInt(fee))) / 1_000_000n, worth)
    return (kept * poolBps) / 10_000n
  }
  const simulateBlocks = async ({ blocks: [block] }: never) => {
    const { calls, stateOverrides } = block as {
      calls: { data?: Hex }[]
      stateOverrides: [{ stateDiff: [{ value: Hex }] }]
    }
    const amount = BigInt(stateOverrides[0].stateDiff[0].value)
    if (calls.some(({ data }) => data && unreachable(data))) {
      throw new HttpRequestError({ url: "https://rpc.invalid", status: 429 })
    }
    if (calls.length === 1) {
      if (reverts(calls[0]!.data!)) return [{ calls: [failure] }]
      routes.push(calls[0]!.data!)
      return [{ calls: [{ status: "success", gasUsed: 200_000n + BigInt(size(calls[0]!.data!)) }] }]
    }
    const { args } = decodeFunctionData({ abi: UniswapV3AdapterAbi, data: calls[1]!.data! })
    if (reverts(calls[1]!.data!)) return [{ calls: [{ status: "success", result: 0n }, failure] }]
    const out = swap(args[0] as Hex, amount)
    return [
      {
        calls: [
          { status: "success", result: 0n },
          { status: "success" },
          { status: "success", result: out },
        ],
      },
    ]
  }
  return {
    routes,
    swap,
    getChainId: async () => 1,
    readContract,
    simulateBlocks,
    getBlock: async () => ({ number: 7n, baseFeePerGas: parseGwei("10"), timestamp: NOW }),
    estimateMaxPriorityFeePerGas: async () => parseGwei("1"),
  } as unknown as PublicClient & { routes: Hex[]; swap: (path: Hex, amount: bigint) => bigint }
}

const bind = (client: PublicClient, holding: ExecutorHolding) =>
  readHoldingRoute(client, HOLDING_ADAPTERS, holding)

const pair = async (from: ExecutorHolding, to: ExecutorHolding, client = fakeChain()) => ({
  client,
  from: await bind(client, from),
  to: await bind(client, to),
})

const hop = (fee: number, tokenOut: Address) => ({ fee, tokenOut })

const packed = (...parts: (Address | number)[]) =>
  concatHex(parts.map((part) => (typeof part === "number" ? numberToHex(part, { size: 3 }) : part)))

const SWAP_ARGS = {
  redeemMinOut: 1n,
  baseMinOut: 1n,
  assetMinOut: 1n,
  minOut: 1n,
  recipientCommitment: `0x${"01".repeat(32)}` as Hex,
}

describe("vaultSwapPaths", () => {
  it.each([
    { case: "WETH into WBTC", from: wethSpot, to: wbtcSpot, path: [WETH, hop(500, WBTC)] },
    { case: "WBTC into WETH", from: wbtcSpot, to: wethSpot, path: [WBTC, hop(500, WETH)] },
    { case: "a USDC vault into WETH", from: usdcVault, to: wethSpot, path: [USDC, hop(500, WETH)] },
    {
      case: "WBTC into a USDC vault",
      from: wbtcSpot,
      to: usdcVault,
      path: [WBTC, hop(500, WETH), hop(500, USDC)],
    },
  ])("joins $case through USDC, dropping the trip there and back", async ({ from, to, path }) => {
    const swap = await pair(from(), to())
    const [tokenIn, ...hops] = path as [Address, ...ReturnType<typeof hop>[]]
    expect(vaultSwapPaths(swap.from, swap.to)).toEqual([{ tokenIn, hops }])
  })

  it("adds a pool either side lists in its pairs, once", async () => {
    const listed = await pair(wethSpot({ pairs: [{ fee: 3000, token: WBTC }] }), wbtcSpot())
    const theirs = await pair(wethSpot(), wbtcSpot({ pairs: [{ fee: 3000, token: WETH }] }))
    const same = await pair(wethSpot({ pairs: [{ fee: 500, token: WBTC }] }), wbtcSpot())
    const both = [
      { tokenIn: WETH, hops: [hop(500, WBTC)] },
      { tokenIn: WETH, hops: [hop(3000, WBTC)] },
    ]
    expect({
      listed: vaultSwapPaths(listed.from, listed.to),
      theirs: vaultSwapPaths(theirs.from, theirs.to),
      same: vaultSwapPaths(same.from, same.to),
    }).toEqual({ listed: both, theirs: both, same: [both[0]] })
  })

  it("joins nothing between legs on different stable tokens, so the swap goes through the base", async () => {
    const vaults = await pair(usdsVault(), usdcVault())
    const intoSpot = await pair(usdsVault(), wethSpot())
    expect(vaultSwapPaths(vaults.from, vaults.to)).toEqual([])
    expect(vaultSwapPaths(intoSpot.from, intoSpot.to)).toEqual([])
    expect(compileVaultSwap(intoSpot.from, intoSpot.to, SWAP_ARGS).calls).toEqual([
      { target: ERC4626_ADAPTER, call: "erc4626Redeem" },
      { target: expect.any(String), call: "usdsToDai" },
      { target: expect.any(String), call: "psmBuyGem" },
      { target: UNISWAP_V3_ADAPTER, call: "uniswapV3ExactIn" },
      { target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" },
    ])
  })
})

describe("compileVaultSwap on a joined path", () => {
  it("swaps WETH for WBTC in one hop, with nothing to redeem or deposit", async () => {
    const { from, to } = await pair(wethSpot(), wbtcSpot())
    const { calls, route } = compileVaultSwap(from, to, SWAP_ARGS)
    expect(calls).toEqual([
      { target: UNISWAP_V3_ADAPTER, call: "uniswapV3ExactIn" },
      { target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" },
    ])
    expect(route.steps.length).toBe(2)
  })

  it("redeems a USDC vault and swaps its USDC straight to WETH", async () => {
    const { from, to } = await pair(usdcVault(), wethSpot())
    expect(compileVaultSwap(from, to, SWAP_ARGS).calls).toEqual([
      { target: ERC4626_ADAPTER, call: "erc4626Redeem" },
      { target: UNISWAP_V3_ADAPTER, call: "uniswapV3ExactIn" },
      { target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" },
    ])
  })

  it("swaps on the path it is given, floored at the asset floor", async () => {
    const { from, to } = await pair(wethSpot({ pairs: [{ fee: 3000, token: WBTC }] }), wbtcSpot())
    const [, pairPath] = vaultSwapPaths(from, to)
    const { route } = compileVaultSwap(from, to, { ...SWAP_ARGS, assetMinOut: 9n, path: pairPath })
    const { args } = decodeFunctionData({ abi: UniswapV3AdapterAbi, data: route.steps[0]!.data })
    const [path, , minOut] = args as [Hex, bigint, bigint]
    expect({ path: unpack(path), minOut }).toEqual({
      path: { tokens: [WETH, WBTC], fees: [3000] },
      minOut: 9n,
    })
  })

  it("burns within the recovery chunk budget on its longest path", async () => {
    const longest: SwapHop[] = [
      { fee: 500, token: WETH },
      { fee: 3000, token: DAI },
      { fee: 100, token: USDS },
      { fee: 500, token: WBTC },
    ]
    const swaps = [
      await pair(usdcVault(), spot(WBTC, longest)),
      await pair(spot(WBTC, longest), usdcVault()),
      await pair(wethSpot(), spot(WBTC, longest)),
    ]
    for (const { from, to } of swaps) {
      const built = buildVaultSwap(from, to, {
        ...SWAP_ARGS,
        from: AztecAddress.fromNumberUnsafe(2),
        amount: ONE,
        proverTip: 0n,
        relayerTip: 1n,
        recovery: { salt: new Fr(3n), account: `0x${"0a".repeat(20)}` },
        recoveryMemo: MEMO,
      })
      expect(built.recoveryChunks).toBeLessThanOrEqual(MOVE_RECOVERY_CHUNKS)
    }
  })
})

const quote = async (
  from: ExecutorHolding,
  to: ExecutorHolding,
  { client = fakeChain(), amount = ONE } = {},
) => {
  const swap = await pair(from, to, client)
  return quoteVaultSwap(client, swap.from, swap.to, {
    amount,
    eth: { feed: ETH_FEED },
    recoveryMemo: MEMO,
  })
}

describe("quoteVaultSwap on a joined path", () => {
  it("floors WETH into WBTC at the feeds' cross price less the slippage", async () => {
    const quoted = await quote(wethSpot(), wbtcSpot())
    const atPrice = (quoted.routed * 3_000n * 10n ** 8n) / (ONE * 60_000n)
    expect(quoted).toMatchObject({
      path: { tokenIn: WETH, hops: [hop(500, WBTC)] },
      baseMinOut: 0n,
      redeemMinOut: quoted.routed,
      assetOut: (atPrice * 9_995n) / 10_000n,
      assetMinOut: (atPrice * 9_800n) / 10_000n,
    })
  })

  it("prices a USDC vault's asset at one dollar", async () => {
    const quoted = await quote(usdcVault(), wethSpot(), { amount: 10_000n * 10n ** 6n })
    const atPrice = (quoted.routed * 10n ** 12n) / 3_000n
    expect(quoted.assetMinOut).toBe((atPrice * 9_800n) / 10_000n)
  })

  it("floors at the larger slippage of the two spot sides", async () => {
    const client = fakeChain(9_600n)
    await expect(quote(wethSpot(), wbtcSpot(), { client })).rejects.toMatchObject({
      code: "move.poolOffPrice",
    })
    const quoted = await quote(wethSpot(), wbtcSpot({ maxSlippageBps: 500 }), { client })
    const atPrice = (quoted.routed * 3_000n * 10n ** 8n) / (ONE * 60_000n)
    expect(quoted.assetMinOut).toBe((atPrice * 9_500n) / 10_000n)
  })

  it.each([
    {
      case: "the joined hop over a costlier pair",
      from: () => wethSpot({ pairs: [{ fee: 3000, token: WBTC }] }),
      to: () => wbtcSpot(),
      amount: ONE,
      path: { tokenIn: WETH, hops: [hop(500, WBTC)] },
    },
    {
      case: "a cheap pair over two joined hops",
      from: () => usdcVault(),
      to: () => wbtcSpot({ pairs: [{ fee: 100, token: USDC }] }),
      amount: 10_000n * 10n ** 6n,
      path: { tokenIn: USDC, hops: [hop(100, WBTC)] },
    },
  ])("takes the better of two quotes: $case", async ({ from, to, amount, path }) => {
    const client = fakeChain()
    const swap = await pair(from(), to(), client)
    expect(vaultSwapPaths(swap.from, swap.to)).toHaveLength(2)
    expect((await quote(from(), to(), { client, amount })).path).toEqual(path)
  })

  it("sizes the tip on the costliest joined path, whichever it takes", async () => {
    const amount = 10_000n * 10n ** 6n
    const withPair = await quote(usdcVault(), wbtcSpot({ pairs: [{ fee: 100, token: USDC }] }), {
      amount,
    })
    const joinedOnly = await quote(usdcVault(), wbtcSpot(), { amount })
    expect(withPair.path?.hops).toEqual([hop(100, WBTC)])
    expect(withPair.relayerTip).toBe(joinedOnly.relayerTip)
  })

  it.each([
    { case: "the pair reverts", reverting: [WETH, 3000, WBTC], path: [hop(500, WBTC)] },
    { case: "the joined pool reverts", reverting: [WETH, 500, WBTC], path: [hop(3000, WBTC)] },
  ])("quotes on the candidate that runs when $case", async ({ reverting, path }) => {
    const client = fakeChain(10_000n, { revertsOn: [packed(...reverting)] })
    const quoted = await quote(wethSpot({ pairs: [{ fee: 3000, token: WBTC }] }), wbtcSpot(), {
      client,
    })
    expect(quoted.path).toEqual({ tokenIn: WETH, hops: path })
  })

  it.each([
    { case: "the pair", unreachable: [WETH, 3000, WBTC] },
    { case: "the joined pool", unreachable: [WETH, 500, WBTC] },
  ])("fails the whole quote when $case cannot be read", async ({ unreachable }) => {
    const client = fakeChain(10_000n, { unreachableOn: [packed(...unreachable)] })
    await expect(
      quote(wethSpot({ pairs: [{ fee: 3000, token: WBTC }] }), wbtcSpot(), { client }),
    ).rejects.toMatchObject({ code: "move.routeUnread", cause: expect.any(HttpRequestError) })
  })

  it("refuses a swap none of whose candidates runs", async () => {
    const client = fakeChain(10_000n, {
      revertsOn: [packed(WETH, 500, WBTC), packed(WETH, 3000, WBTC)],
    })
    await expect(
      quote(wethSpot({ pairs: [{ fee: 3000, token: WBTC }] }), wbtcSpot(), { client }),
    ).rejects.toMatchObject({ code: "move.routeUnread" })
  })

  it("refuses a pool already under the cross price before any burn", async () => {
    const client = fakeChain(9_700n)
    await expect(quote(wethSpot(), wbtcSpot(), { client })).rejects.toMatchObject({
      code: "move.poolOffPrice",
      data: { quoted: expect.any(String), bound: expect.any(String) },
    })
    // Only the route's sizing ran; the route held to floors never did.
    expect(client.routes.length).toBe(1)
  })
})
