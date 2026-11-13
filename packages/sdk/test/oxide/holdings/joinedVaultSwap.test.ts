import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { UniswapV3AdapterAbi } from "@oxide/l1-contracts/artifacts.js"
import type { ExecutorHolding, SwapHop } from "@obsidion/core/oxide"
import { HttpRequestError, concatHex, decodeFunctionData, numberToHex } from "viem"
import type { Address, Hex } from "viem"
import { MOVE_RECOVERY_CHUNKS } from "../../../src/oxide/holdings/moveRoute.js"
import { SIZING_TIP_LANE } from "../../../src/oxide/holdings/tipLane.js"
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
  WETH,
  WETH_ADAPTER,
} from "./holdingFixtures.js"
import {
  ETH_FEED,
  ONE,
  WBTC,
  fakeChain,
  pair,
  spot,
  unpack,
  usdcVault,
  usdsVault,
  wbtcSpot,
  wethSpot,
} from "./mainnetChain.js"

const MEMO = encodeWithdrawalMemo({ vaultMove: { nonce: `0x${"02".repeat(32)}` } })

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
  it("swaps WETH for WBTC in one hop, after the lane that tips its relayer", async () => {
    const { from, to } = await pair(wethSpot(), wbtcSpot())
    const { calls } = compileVaultSwap(from, to, { ...SWAP_ARGS, tipLane: SIZING_TIP_LANE })
    expect(calls).toEqual([
      { target: UNISWAP_V3_ADAPTER, call: "uniswapV3ExactIn" },
      { target: WETH_ADAPTER, call: "unwrapWeth" },
      { target: WETH_ADAPTER, call: "wrapEth" },
      { target: UNISWAP_V3_ADAPTER, call: "uniswapV3ExactIn" },
      { target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" },
    ])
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
    const { route } = compileVaultSwap(from, to, {
      ...SWAP_ARGS,
      assetMinOut: 9n,
      path: pairPath,
      tipLane: SIZING_TIP_LANE,
    })
    const swap = route.steps.at(-2)!
    const { args } = decodeFunctionData({ abi: UniswapV3AdapterAbi, data: swap.data })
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
      { ...(await pair(usdcVault(), spot(WBTC, longest))), tipLane: undefined },
      { ...(await pair(wethSpot(), spot(WBTC, longest))), tipLane: SIZING_TIP_LANE },
    ]
    for (const { from, to, tipLane } of swaps) {
      const built = buildVaultSwap(from, to, {
        ...SWAP_ARGS,
        from: AztecAddress.fromNumberUnsafe(2),
        amount: ONE,
        proverTip: 0n,
        relayerTip: 1n,
        recovery: { salt: new Fr(3n), account: `0x${"0a".repeat(20)}` },
        recoveryMemo: MEMO,
        ...(tipLane && { tipLane }),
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
