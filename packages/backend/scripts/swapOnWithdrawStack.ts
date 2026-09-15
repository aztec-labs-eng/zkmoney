import { deployL1Contract } from "@aztec/ethereum/deploy-l1-contract"
import type { ExtendedViemWalletClient } from "@aztec/ethereum/types"
import {
  MockCurve3PoolAbi,
  MockCurve3PoolBytecode,
  MockUniversalRouterAbi,
  MockUniversalRouterBytecode,
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
  TestERC20Abi,
  TestERC20Bytecode,
  deploySwapEscrowFactory,
} from "@oxide/l1-contracts"
import type { Address, Hex, createPublicClient } from "viem"

const ONE_TOKEN = 10n ** 18n

// Mock output per 1e18 DAI in: 0.99 tokens (off parity so a rate mixup shows in amounts) and
// 1/3000 ETH (the price-feed stub's $3,000).
const SWAP_STABLE_RATE = 99n * 10n ** 16n
/** The escrow's ETH/USD feed answer, 8-decimal Chainlink scale — the $3,000 SWAP_ETH_RATE assumes. */
const SWAP_ETH_USD_PRICE = 3000_00000000n
export const SWAP_ETH_RATE = 10n ** 18n / 3000n
const SWAP_ROUTER_TOKEN_LIQUIDITY = 1_000_000n * ONE_TOKEN

/**
 * Swap-on-withdraw stack: mock output tokens + a pre-funded MockUniversalRouter stand in for
 * Uniswap, so every escrow route executes on a chain without Curve or Uniswap. USDC/USDT pay 18-dp
 * mock ERC20s; the ETH route pays the router's own ETH through its UNWRAP_WETH branch, so a
 * caller that funds it with nothing gets no ETH route. WETH only marks the route's
 * last hop, so a plain marker address serves. The factory's CREATE2 escrows commit to these exact
 * addresses.
 */
export async function deploySwapOnWithdrawStack(
  client: ExtendedViemWalletClient,
  publicClient: ReturnType<typeof createPublicClient>,
  dai: Address,
  options: { routerEthLiquidity: bigint },
): Promise<Address> {
  const owner = client.account.address
  const deployToken = async (name: string, symbol: string): Promise<Address> => {
    const { address } = await deployL1Contract(client, TestERC20Abi, TestERC20Bytecode, [
      name,
      symbol,
      owner,
    ])
    return address.toString() as Address
  }
  const usdc = await deployToken("Mock USDC", "mUSDC")
  const usdt = await deployToken("Mock USDT", "mUSDT")
  const weth = `0x${"ee".repeat(20)}` as Address
  const { address: routerAddress } = await deployL1Contract(
    client,
    MockUniversalRouterAbi,
    MockUniversalRouterBytecode,
    [],
  )
  const router = routerAddress.toString() as Address
  // The stable routes settle through Curve rather than the router, and the escrow prices its ETH
  // route off a feed, so both are part of the address the escrow commits to.
  const { address: threePoolAddress } = await deployL1Contract(
    client,
    MockCurve3PoolAbi,
    MockCurve3PoolBytecode,
    [],
  )
  const threePool = threePoolAddress.toString() as Address
  const { address: ethUsdFeedAddress } = await deployL1Contract(
    client,
    MockV3AggregatorAbi,
    MockV3AggregatorBytecode,
    [8, SWAP_ETH_USD_PRICE],
  )
  const ethUsdFeed = ethUsdFeedAddress.toString() as Address

  const waitFor = async (hash: Hex) => {
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    if (receipt.status !== "success") throw new Error(`swap stack setup tx ${hash} reverted`)
  }
  for (const token of [usdc, usdt]) {
    for (const holder of [router, threePool]) {
      await waitFor(
        await client.writeContract({
          address: token,
          abi: TestERC20Abi,
          functionName: "mint",
          args: [holder, SWAP_ROUTER_TOKEN_LIQUIDITY],
        }),
      )
    }
  }
  await waitFor(
    await client.writeContract({
      address: threePool,
      abi: MockCurve3PoolAbi,
      functionName: "setCoins",
      args: [dai, usdc, usdt],
    }),
  )
  for (const tokenOut of [usdc, usdt]) {
    await waitFor(
      await client.writeContract({
        address: threePool,
        abi: MockCurve3PoolAbi,
        functionName: "setRate",
        args: [tokenOut, SWAP_STABLE_RATE],
      }),
    )
  }
  for (const [tokenOut, rate] of [
    [usdc, SWAP_STABLE_RATE],
    [usdt, SWAP_STABLE_RATE],
    [weth, SWAP_ETH_RATE],
  ] as const) {
    await waitFor(
      await client.writeContract({
        address: router,
        abi: MockUniversalRouterAbi,
        functionName: "setRate",
        args: [tokenOut, rate],
      }),
    )
  }
  if (options.routerEthLiquidity > 0n) {
    await waitFor(await client.sendTransaction({ to: router, value: options.routerEthLiquidity }))
  }

  // The vendored viem's PublicClient is structurally incompatible with the workspace one.
  return (await deploySwapEscrowFactory(
    client,
    publicClient as Parameters<typeof deploySwapEscrowFactory>[1],
    { dai, usdc, usdt, weth, router, threePool, ethUsdFeed },
  )) as Address
}
