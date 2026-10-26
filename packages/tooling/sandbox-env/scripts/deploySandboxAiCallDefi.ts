/**
 * Deploys the DeFi contracts that the assistant's 20 sandbox interactions call: real Uniswap V2, Uniswap v3, Universal
 * Router, Permit2, Morpho Blue and MerkleDistributor releases, and faithful mocks of Aave v3, Compound v3, a Curve NG
 * pool, sDAI, LitePSM, Balancer V2, Pendle and a V2 zap. Anvil #7 deploys and owns them, so their transactions do not
 * race the relayer and the token owner on anvil #0. Anvil #0 only mints the sandbox DAI and USDC.
 */
import {
  AiCallAavePoolAbi,
  AiCallAavePoolBytecode,
} from "@oxide/l1-contracts/abis/AiCallAavePool.js"
import {
  AiCallBalancerVaultAbi,
  AiCallBalancerVaultBytecode,
} from "@oxide/l1-contracts/abis/AiCallBalancerVault.js"
import { AiCallCometAbi, AiCallCometBytecode } from "@oxide/l1-contracts/abis/AiCallComet.js"
import {
  AiCallCurveStablePoolAbi,
  AiCallCurveStablePoolBytecode,
} from "@oxide/l1-contracts/abis/AiCallCurveStablePool.js"
import { AiCallLitePsmAbi, AiCallLitePsmBytecode } from "@oxide/l1-contracts/abis/AiCallLitePsm.js"
import {
  AiCallPendleRouterAbi,
  AiCallPendleRouterBytecode,
} from "@oxide/l1-contracts/abis/AiCallPendleRouter.js"
import {
  AiCallSavingsDaiAbi,
  AiCallSavingsDaiBytecode,
} from "@oxide/l1-contracts/abis/AiCallSavingsDai.js"
import { AiCallV2ZapAbi, AiCallV2ZapBytecode } from "@oxide/l1-contracts/abis/AiCallV2Zap.js"
import {
  MerkleDistributorAbi,
  MerkleDistributorBytecode,
} from "@oxide/l1-contracts/abis/MerkleDistributor.js"
import { MockDaiUsdsAbi, MockDaiUsdsBytecode } from "@oxide/l1-contracts/abis/MockDaiUsds.js"
import { MorphoBlueAbi, MorphoBlueBytecode } from "@oxide/l1-contracts/abis/MorphoBlue.js"
import { MorphoIrmMockAbi, MorphoIrmMockBytecode } from "@oxide/l1-contracts/abis/MorphoIrmMock.js"
import {
  MorphoOracleMockAbi,
  MorphoOracleMockBytecode,
} from "@oxide/l1-contracts/abis/MorphoOracleMock.js"
import { Permit2Abi, Permit2Bytecode } from "@oxide/l1-contracts/abis/Permit2.js"
import {
  UniswapV2FactoryAbi,
  UniswapV2FactoryBytecode,
} from "@oxide/l1-contracts/abis/UniswapV2Factory.js"
import { UniswapV2PairBytecode } from "@oxide/l1-contracts/abis/UniswapV2Pair.js"
import {
  UniswapV2Router02Abi,
  UniswapV2Router02Bytecode,
} from "@oxide/l1-contracts/abis/UniswapV2Router02.js"
import {
  UniswapV3FactoryAbi,
  UniswapV3FactoryBytecode,
} from "@oxide/l1-contracts/abis/UniswapV3Factory.js"
import { UniswapV3PoolBytecode } from "@oxide/l1-contracts/abis/UniswapV3Pool.js"
import {
  UniswapV3PositionManagerAbi,
  UniswapV3PositionManagerBytecode,
} from "@oxide/l1-contracts/abis/UniswapV3PositionManager.js"
import {
  UniswapV3SwapRouterAbi,
  UniswapV3SwapRouterBytecode,
} from "@oxide/l1-contracts/abis/UniswapV3SwapRouter.js"
import {
  UniversalRouterAbi,
  UniversalRouterBytecode,
} from "@oxide/l1-contracts/abis/UniversalRouter.js"
import { WETH9Abi, WETH9Bytecode } from "@oxide/l1-contracts/abis/WETH9.js"
import { TestERC20Abi, TestERC20Bytecode } from "@oxide/l1-contracts"
import { airdropTree, type AirdropClaim } from "@oxide/experiments/ai_call/merkle_tree.js"
import type {
  AiCallSandboxDefi,
  MorphoMarketParams,
} from "@oxide/experiments/ai_call/sandbox_registry.js"
import {
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  getAddress,
  http,
  keccak256,
  maxUint256,
  parseEther,
  zeroAddress,
  type Abi,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"

/** Anvil account #0. It owns the sandbox DAI, USDC and USDT and can mint them. */
const TOKEN_OWNER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
/** Anvil account #7. No other sandbox component signs with it. */
export const DEFI_OWNER_KEY = "0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356"
/** Anvil accounts #1 to #3 hold airdrop claims, so a fresh airdrop has claims beside the demo recipient. */
const AIRDROP_ACCOUNTS: Address[] = [
  "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
  "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
  "0x90F79bf6EB2c4f870365E96Ff7cd0e2f8AaD9fc0",
]
export const AIRDROP_AMOUNT = parseEther("1000")

const ONE = 10n ** 18n
const MILLION = 1_000_000n * ONE
const Q192 = 1n << 192n
/** One wstETH is worth 1.2 WETH, and one WETH 2,000 DAI. */
const DAI_PER_WETH = 2000n
const MORPHO_LLTV = 860_000_000_000_000_000n
const MORPHO_ORACLE_PRICE = 2400n * 10n ** 36n

function isqrt(value: bigint): bigint {
  if (value < 2n) return value
  let x = value
  let y = (x + 1n) / 2n
  while (y < x) {
    x = y
    y = (x + value / x) / 2n
  }
  return x
}

/** Sorts two tokens as Uniswap does, and gives the `sqrtPriceX96` at which `b` is worth `num/den` of `a`. */
function v3Pool(a: Address, b: Address, num: bigint, den: bigint) {
  const aFirst = BigInt(a) < BigInt(b)
  // The price is token1 per token0. With a first, one a buys den/num of b.
  const [pNum, pDen] = aFirst ? [den, num] : [num, den]
  return {
    token0: aFirst ? a : b,
    token1: aFirst ? b : a,
    sqrtPriceX96: isqrt((pNum * Q192) / pDen),
    aFirst,
  }
}

function fullRange(spacing: number): [number, number] {
  const max = Math.floor(887272 / spacing) * spacing
  return [-max, max]
}

export function defiClients(l1RpcUrl: string) {
  const owner = privateKeyToAccount(DEFI_OWNER_KEY)
  const tokenOwner = privateKeyToAccount(TOKEN_OWNER_KEY)
  const publicClient = createPublicClient({ chain: foundry, transport: http(l1RpcUrl) })
  const walletOf = (account: typeof owner) =>
    createWalletClient({ account, chain: foundry, transport: http(l1RpcUrl) })
  const wallet = walletOf(owner)
  const waitFor = async (hash: Hex, what: string) => {
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    if (receipt.status !== "success") throw new Error(`${what} reverted (${hash})`)
    return receipt
  }
  const deploy = async (abi: unknown, bytecode: Hex, args: readonly unknown[], what: string) => {
    const hash = await wallet.deployContract({ abi: abi as Abi, bytecode, args } as never)
    return getAddress((await waitFor(hash, what)).contractAddress!)
  }
  const write = async (
    address: Address,
    abi: unknown,
    functionName: string,
    args: readonly unknown[],
    value?: bigint,
  ) =>
    waitFor(
      await wallet.writeContract({ address, abi: abi as Abi, functionName, args, value } as never),
      `${functionName} on ${address}`,
    )
  /** Mints a sandbox token from anvil #0, which owns DAI, USDC and USDT. */
  const mintAsTokenOwner = async (token: Address, to: Address, amount: bigint) =>
    waitFor(
      await walletOf(tokenOwner).writeContract({
        address: token,
        abi: TestERC20Abi,
        functionName: "mint",
        args: [to, amount],
      }),
      `mint to ${to}`,
    )
  return { owner, publicClient, wallet, waitFor, deploy, write, mintAsTokenOwner }
}

/** Deploys a MerkleDistributor of a new airdrop token or of `token`, funded for anvil #1 to #3 and `extra`. */
export async function deployAirdrop(
  l1RpcUrl: string,
  token: Address,
  extra: Address[] = [],
): Promise<AiCallSandboxDefi["airdrop"]> {
  const { deploy, write } = defiClients(l1RpcUrl)
  const accounts = [...new Set([...AIRDROP_ACCOUNTS, ...extra].map((a) => getAddress(a)))]
  const claims: AirdropClaim[] = accounts.map((account) => ({ account, amount: AIRDROP_AMOUNT }))
  const { root } = airdropTree(claims)
  const distributor = await deploy(
    MerkleDistributorAbi,
    MerkleDistributorBytecode,
    [token, root],
    "MerkleDistributor",
  )
  await write(token, TestERC20Abi, "mint", [distributor, AIRDROP_AMOUNT * BigInt(claims.length)])
  return {
    distributor,
    token,
    claims: claims.map((c) => ({ account: c.account, amount: c.amount.toString() })),
  }
}

export async function deployAiCallDefi(
  l1RpcUrl: string,
  dai: Address,
  usdc: Address,
): Promise<AiCallSandboxDefi> {
  const { owner, publicClient, deploy, write, mintAsTokenOwner } = defiClients(l1RpcUrl)
  const me = owner.address
  const step = (what: string) => console.log(`AI call DeFi: ${what}`)

  step("tokens")
  await mintAsTokenOwner(dai, me, 20n * MILLION)
  await mintAsTokenOwner(usdc, me, 20n * MILLION)
  const testToken = (name: string, symbol: string) =>
    deploy(TestERC20Abi, TestERC20Bytecode, [name, symbol, me], symbol)
  const weth = await deploy(WETH9Abi, WETH9Bytecode, [], "WETH9")
  await write(weth, WETH9Abi, "deposit", [], 3000n * ONE)
  const wsteth = await testToken("Wrapped liquid staked Ether 2.0", "wstETH")
  const usds = await testToken("USDS Stablecoin", "USDS")
  const pt = await testToken("PT Ethena sUSDE 26MAR2027", "PT-sUSDe")
  const pendleMarket = await testToken("Pendle Market PT-sUSDe", "PENDLE-LPT")
  const oxa = await testToken("Oxide Airdrop", "OXA")
  await write(wsteth, TestERC20Abi, "mint", [me, 10_000n * ONE])
  const approveAll = async (tokens: Address[], spender: Address) => {
    for (const token of tokens) await write(token, TestERC20Abi, "approve", [spender, maxUint256])
  }

  step("Uniswap V2")
  const v2Factory = await deploy(UniswapV2FactoryAbi, UniswapV2FactoryBytecode, [me], "V2 factory")
  const v2Router = await deploy(
    UniswapV2Router02Abi,
    UniswapV2Router02Bytecode,
    [v2Factory, weth],
    "V2 router",
  )
  await approveAll([dai, usdc, weth], v2Router)
  const deadline = (await publicClient.getBlock()).timestamp + 365n * 86_400n
  for (const [a, b, amountA, amountB] of [
    [dai, weth, 1_000_000n * ONE, 500n * ONE],
    [weth, usdc, 500n * ONE, 1_000_000n * ONE],
    [dai, usdc, MILLION, MILLION],
  ] as const) {
    await write(v2Router, UniswapV2Router02Abi, "addLiquidity", [
      a,
      b,
      amountA,
      amountB,
      0n,
      0n,
      me,
      deadline,
    ])
  }
  const daiUsdcPair = getAddress(
    (await publicClient.readContract({
      address: v2Factory,
      abi: UniswapV2FactoryAbi,
      functionName: "getPair",
      args: [dai, usdc],
    })) as Address,
  )

  step("Uniswap v3")
  const v3Factory = await deploy(UniswapV3FactoryAbi, UniswapV3FactoryBytecode, [], "V3 factory")
  // v3-core 1.0.1 enables 0.05%, 0.3% and 1%. Mainnet governance added the 0.01% tier later, with this call.
  await write(v3Factory, UniswapV3FactoryAbi, "enableFeeAmount", [100, 1])
  const swapRouter = await deploy(
    UniswapV3SwapRouterAbi,
    UniswapV3SwapRouterBytecode,
    [v3Factory, weth],
    "V3 SwapRouter",
  )
  const positionManager = await deploy(
    UniswapV3PositionManagerAbi,
    UniswapV3PositionManagerBytecode,
    [v3Factory, weth, zeroAddress],
    "V3 NonfungiblePositionManager",
  )
  await approveAll([dai, usdc, weth, wsteth], positionManager)
  const v3Pools = [
    { a: dai, b: usdc, fee: 100, spacing: 1, num: 1n, den: 1n, amountA: MILLION, amountB: MILLION },
    {
      a: dai,
      b: weth,
      fee: 500,
      spacing: 10,
      num: DAI_PER_WETH,
      den: 1n,
      amountA: MILLION,
      amountB: 500n * ONE,
    },
    {
      a: weth,
      b: wsteth,
      fee: 100,
      spacing: 1,
      num: 12n,
      den: 10n,
      amountA: 600n * ONE,
      amountB: 500n * ONE,
    },
  ]
  let daiUsdcPool: Address = zeroAddress
  for (const p of v3Pools) {
    const pool = v3Pool(p.a, p.b, p.num, p.den)
    await write(
      positionManager,
      UniswapV3PositionManagerAbi,
      "createAndInitializePoolIfNecessary",
      [pool.token0, pool.token1, p.fee, pool.sqrtPriceX96],
    )
    const [tickLower, tickUpper] = fullRange(p.spacing)
    await write(positionManager, UniswapV3PositionManagerAbi, "mint", [
      {
        token0: pool.token0,
        token1: pool.token1,
        fee: p.fee,
        tickLower,
        tickUpper,
        amount0Desired: pool.aFirst ? p.amountA : p.amountB,
        amount1Desired: pool.aFirst ? p.amountB : p.amountA,
        amount0Min: 0n,
        amount1Min: 0n,
        recipient: me,
        deadline,
      },
    ])
    if (p.a === dai && p.b === usdc) {
      daiUsdcPool = getAddress(
        (await publicClient.readContract({
          address: v3Factory,
          abi: UniswapV3FactoryAbi,
          functionName: "getPool",
          args: [dai, usdc, 100],
        })) as Address,
      )
    }
  }

  step("Permit2 and the Universal Router")
  const permit2 = await deploy(Permit2Abi, Permit2Bytecode, [], "Permit2")
  const universalRouter = await deploy(
    UniversalRouterAbi,
    UniversalRouterBytecode,
    [
      {
        permit2,
        weth9: weth,
        v2Factory,
        v3Factory,
        pairInitCodeHash: keccak256(UniswapV2PairBytecode),
        poolInitCodeHash: keccak256(UniswapV3PoolBytecode),
        v4PoolManager: zeroAddress,
        v3NFTPositionManager: positionManager,
        v4PositionManager: zeroAddress,
        spokePool: zeroAddress,
      },
    ],
    "Universal Router",
  )

  step("Sky, Aave, Compound, Curve, sDAI, LitePSM")
  const daiUsds = await deploy(MockDaiUsdsAbi, MockDaiUsdsBytecode, [dai, usds, me], "DaiUsds")
  await write(usds, TestERC20Abi, "addMinter", [daiUsds])
  const aavePool = await deploy(
    AiCallAavePoolAbi,
    AiCallAavePoolBytecode,
    [dai, 32n * 10n ** 24n, "Aave Ethereum DAI", "aEthDAI"],
    "Aave pool",
  )
  const aToken = getAddress(
    (await publicClient.readContract({
      address: aavePool,
      abi: AiCallAavePoolAbi,
      functionName: "A_TOKEN",
    })) as Address,
  )
  await write(dai, TestERC20Abi, "transfer", [aToken, 100_000n * ONE])
  const comet = await deploy(AiCallCometAbi, AiCallCometBytecode, [dai, 450n], "Comet")
  await write(dai, TestERC20Abi, "transfer", [comet, 100_000n * ONE])
  const curve = await deploy(
    AiCallCurveStablePoolAbi,
    AiCallCurveStablePoolBytecode,
    [dai, usdc, "Curve.fi Factory Plain Pool: DAI/USDC", "DAIUSDC-ng"],
    "Curve pool",
  )
  await approveAll([dai, usdc], curve)
  await write(curve, AiCallCurveStablePoolAbi, "add_liquidity", [[MILLION, MILLION], 0n, me])
  const sdai = await deploy(AiCallSavingsDaiAbi, AiCallSavingsDaiBytecode, [dai], "sDAI")
  const litePsm = await deploy(AiCallLitePsmAbi, AiCallLitePsmBytecode, [dai, usdc, 18], "LitePSM")
  await write(usdc, TestERC20Abi, "transfer", [litePsm, MILLION])

  step("Balancer, Pendle, the V2 zap")
  const balancerVault = await deploy(
    AiCallBalancerVaultAbi,
    AiCallBalancerVaultBytecode,
    [],
    "Balancer vault",
  )
  const poolArgs = [dai, usdc, 999n * 10n ** 15n] as const
  const { result: daiUsdcPoolId } = await publicClient.simulateContract({
    account: owner,
    address: balancerVault,
    abi: AiCallBalancerVaultAbi,
    functionName: "registerPool",
    args: poolArgs,
  })
  await write(balancerVault, AiCallBalancerVaultAbi, "registerPool", poolArgs)
  await write(usdc, TestERC20Abi, "transfer", [balancerVault, MILLION])
  const pendleRouter = await deploy(
    AiCallPendleRouterAbi,
    AiCallPendleRouterBytecode,
    [],
    "Pendle router",
  )
  await write(pendleRouter, AiCallPendleRouterAbi, "setMarket", [
    pendleMarket,
    dai,
    pt,
    95n * 10n ** 16n,
  ])
  await write(pt, TestERC20Abi, "mint", [pendleRouter, MILLION])
  const v2Zap = await deploy(AiCallV2ZapAbi, AiCallV2ZapBytecode, [v2Router], "V2 zap")

  step("Morpho Blue")
  const morpho = await deploy(MorphoBlueAbi, MorphoBlueBytecode, [me], "Morpho Blue")
  const oracle = await deploy(MorphoOracleMockAbi, MorphoOracleMockBytecode, [], "Morpho oracle")
  await write(oracle, MorphoOracleMockAbi, "setPrice", [MORPHO_ORACLE_PRICE])
  const irm = await deploy(MorphoIrmMockAbi, MorphoIrmMockBytecode, [], "Morpho IRM")
  await write(morpho, MorphoBlueAbi, "enableIrm", [irm])
  await write(morpho, MorphoBlueAbi, "enableLltv", [MORPHO_LLTV])
  const market = { loanToken: dai, collateralToken: wsteth, oracle, irm, lltv: MORPHO_LLTV }
  await write(morpho, MorphoBlueAbi, "createMarket", [market])
  const marketId = keccak256(
    encodeAbiParameters(
      [
        { type: "address" },
        { type: "address" },
        { type: "address" },
        { type: "address" },
        { type: "uint256" },
      ],
      [market.loanToken, market.collateralToken, market.oracle, market.irm, market.lltv],
    ),
  )

  step("airdrop")
  const airdrop = await deployAirdrop(l1RpcUrl, oxa)

  const marketParams: MorphoMarketParams = { ...market, lltv: MORPHO_LLTV.toString() }
  return {
    weth,
    wsteth,
    usds,
    uniswapV2: { factory: v2Factory, router: v2Router, daiUsdcPair },
    uniswapV3: { factory: v3Factory, swapRouter, positionManager, daiUsdcPool },
    permit2,
    universalRouter,
    daiUsds,
    aave: { pool: aavePool, aToken },
    comet,
    curve,
    sdai,
    litePsm,
    balancer: { vault: balancerVault, daiUsdcPoolId },
    pendle: { router: pendleRouter, market: pendleMarket, pt },
    v2Zap,
    morpho: { morpho, market: marketParams, marketId },
    airdrop,
  }
}
