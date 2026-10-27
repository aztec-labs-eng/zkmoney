/**
 * Requires `pnpm sandbox:up --no-ticker`, which deploys the WETH bridge and the swap feature beside DAI, with the mock
 * TEE and the real oxide-relayer. Each swap is one burn into the source bridge's MultiStepExecutor; only the relayer
 * finalizes it, which swaps on the mock market and deposits into the other bridge for the account to claim.
 * Run: pnpm --dir packages/sdk test:paylink-relayer test/sandbox/bridgeSwap.relayer.test.ts
 */
import { expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import {
  createPublicClient,
  erc20Abi,
  fallback,
  http,
  keccak256,
  parseAbi,
  toBytes,
  type Address,
  type Hex,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { featureBridge, oxideManifestEntries, pinnedOxideDeployment } from "@obsidion/core/oxide"
import { PlainWithdrawalSubsidyAbi } from "@oxide/l1-contracts"
import { OxidePortalAbi } from "@oxide/l1-contracts/abis/OxidePortal.js"
import { uniswapV3Path } from "@oxide/l1-contracts/multi_step_executor.js"
import { bridgeSwapAmountIn, buildBridgeSwap } from "@oxide/oxide-client/executors/bridge_swap.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import {
  EcdsaK256AlphaAuthProvider,
  PAR_TIP_TOKEN,
  TokenService,
  hasClaimFpcSubscription,
  loadTeeSigner,
  quoteBridgeSwapTip,
  readWithdrawalFee,
} from "../../src/index.js"
import type { ClaimSponsorContext } from "../../src/services/claimSponsor.js"
import { advanceChain, setupTest, waitForBridgeMessage } from "../utils/index.js"
import { fundOxideDeposit } from "../utils/oxideDeposit.js"
import {
  setupClaimFPC,
  makeTestClaimFpcConfig,
  openRailSpec,
  fixtureRail,
  TEST_RAIL_REGISTERED,
  makeNameClaimWitness,
  nameClaimGate,
} from "../utils/claimFpcFixture.js"
import { shareStackTokenImmutables } from "../utils/oxideTokenSandbox.js"

const FUNDED = 600n * 10n ** 18n
const SLIPPAGE_BPS = 50n
const QUOTER_ABI = parseAbi([
  "function quoteExactInput(bytes path, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
])

/** The sandbox's swap feature, from the manifest it serves. */
async function liveSwapSandbox() {
  const url = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Sandbox manifest ${url}: HTTP ${response.status}`)
  const manifest = await response.json()
  const entries = oxideManifestEntries(manifest) as { portal: string }[]
  const { deployment } = pinnedOxideDeployment(manifest, {
    portal: process.env.OXIDE_PORTAL ?? entries.at(-1)!.portal,
  })
  const feature = deployment.features?.find((f) => f.project === "swap")
  if (!feature) throw new Error("The sandbox lists no swap feature; bring it up from this branch")
  const dai = featureBridge(deployment, feature, "dai")
  const weth = featureBridge(deployment, feature, "weth")
  if (!dai || !weth) throw new Error(`Swap feature ${feature.id} binds no DAI or WETH bridge`)
  return { dai, weth, contracts: feature.contracts as Record<string, Address> }
}

it("swaps DAI into the WETH bridge and back through the running relayer", async () => {
  const { dai, weth, contracts } = await liveSwapSandbox()
  const client = createPublicClient({
    chain: foundry,
    transport: http(process.env.L1_RPC_URL ?? "http://localhost:8545"),
  })
  shareStackTokenImmutables(client, dai.tuple, weth.tuple)
  const { wallet, node, accounts, sponsoredFeePaymentMethod } = await setupTest()
  try {
    const signerClient = createPublicClient({
      chain: foundry,
      transport: fallback([http(process.env.L1_RPC_URL ?? "http://localhost:8545")]),
    }) as unknown as Parameters<typeof loadTeeSigner>[2]
    const fixture = await setupClaimFPC(
      wallet,
      accounts[0]!,
      sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec({ maxTx: 4 })]),
    )
    const rail = fixtureRail(fixture, TEST_RAIL_REGISTERED)
    const account = await wallet.createObsidionAccount(
      Fr.random(),
      new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer()),
    )
    const { witness } = await makeNameClaimWitness(
      account.getAddress(),
      toBytes(keccak256(toBytes(account.getAddress().toString()))),
      generatePrivateKey(),
    )
    const sponsor = async (): Promise<ClaimSponsorContext> => {
      const base = {
        fpcAddress: fixture.fpcAddress,
        fpcArtifact: fixture.fpcArtifact,
        railId: rail.railId,
        gate: rail.gate,
        policy: rail.policy,
      }
      const subscribed = await hasClaimFpcSubscription(
        wallet,
        fixture.fpcAddress,
        fixture.fpcArtifact,
        account.getAddress(),
        rail.railId,
      )
      return subscribed ? base : { ...base, subscribe: { gate: nameClaimGate(witness) } }
    }
    const tokenService = async (tuple: typeof dai.tuple) =>
      TokenService.create(
        wallet,
        account,
        AztecAddress.fromStringUnsafe(tuple.l2Token),
        await loadTeeSigner(tuple.enclaveUrl, tuple.portal as Hex, signerClient),
      )
    const tokens = { dai: await tokenService(dai.tuple), weth: await tokenService(weth.tuple) }
    const bridges = { dai, weth }
    const recoveryAccount = EthAddress.fromString(privateKeyToAccount(generatePrivateKey()).address)
    const ethUsdFeed = (await client.readContract({
      address: dai.tuple.withdrawalSubsidy as Address,
      abi: PlainWithdrawalSubsidyAbi,
      functionName: "PRICE_FEED",
    })) as Address

    const funded = await fundOxideDeposit(account.getAddress().toString(), FUNDED)
    await tokens.dai.claimSweptDeposit({
      inboxIndex: BigInt(funded.leafIndex),
      amount: BigInt(funded.amount),
      recipient: account.getAddress(),
      sharedSecretSalt: Fr.fromString(funded.messageSecret),
    })

    /** Burns `amount` of `from` into its MultiStepExecutor and claims what lands in `to`. */
    const swap = async (from: "dai" | "weth", to: "dai" | "weth", amount: bigint) => {
      const source = bridges[from]
      const destination = bridges[to]
      const executor = EthAddress.fromString(contracts[`${from}MultiStepExecutor`]!)
      const fee = await readWithdrawalFee(client, executor)
      const { relayerTip } = await quoteBridgeSwapTip(client as never, {
        ethUsdFeed,
        token: from === "weth" ? { kind: "feed", feed: ethUsdFeed, decimals: 18 } : PAR_TIP_TOKEN,
      })
      const amountIn = bridgeSwapAmountIn({
        executor: { address: executor, fee },
        amount,
        proverTip: 0n,
        relayerTip,
      })
      const path = uniswapV3Path(
        [source.underlying as Address, destination.underlying as Address],
        [500],
      )
      const { result } = await client.simulateContract({
        address: contracts.uniswapV3Quoter!,
        abi: QUOTER_ABI,
        functionName: "quoteExactInput",
        args: [path, amountIn],
      })
      const expectedOut = result[0]
      const secret = Fr.random()
      const recipientCommitment = (
        await computeRecipientCommitment(secret, account.getAddress())
      ).toString() as Hex
      const built = buildBridgeSwap({
        from: account.getAddress(),
        executor: { address: executor, fee },
        amount,
        proverTip: 0n,
        relayerTip,
        recoveryAccount,
        adapters: {
          uniswapV3: EthAddress.fromString(contracts.uniswapV3Adapter!),
          portalDeposit: EthAddress.fromString(contracts.portalDepositAdapter!),
        },
        path: {
          tokens: [
            EthAddress.fromString(source.underlying),
            EthAddress.fromString(destination.underlying),
          ],
          fees: [500],
        },
        destinationPortal: EthAddress.fromString(destination.portal),
        recipientCommitment,
        minOut: (expectedOut * (10_000n - SLIPPAGE_BPS)) / 10_000n,
      })
      const fromBlock = await client.getBlockNumber()
      await tokens[from].exitToL1PrivateSponsored(
        EthAddress.fromString(destination.portal),
        amount.toString(),
        await sponsor(),
        {
          userAccount: account,
          useRawAmount: true,
          proverTip: 0n,
          withdrawal: {
            tuple: source.tuple,
            l1: client,
            multiStep: {
              executor: executor.toString() as Address,
              userPayload: built.operation.userPayload,
              withdrawalFee: fee,
            },
          },
        },
      )
      const deposit = await vi.waitFor(
        async () => {
          await advanceChain(wallet, accounts[0]!, sponsoredFeePaymentMethod)
          const [log] = await client.getContractEvents({
            address: destination.portal as Address,
            abi: OxidePortalAbi,
            eventName: "Deposit",
            args: { recipientCommitment },
            fromBlock,
          })
          if (!log) throw new Error(`the ${from} → ${to} swap has not deposited yet`)
          return log.args
        },
        { timeout: 360_000, interval: 10_000 },
      )
      expect(
        await client.readContract({
          address: destination.underlying as Address,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [contracts.portalDepositAdapter!],
        }),
      ).toBe(0n)
      await waitForBridgeMessage(node, Fr.fromHexString(deposit.key!))
      await tokens[to].claimSweptDeposit({
        inboxIndex: deposit.index!,
        amount: deposit.amount!,
        recipient: account.getAddress(),
        sharedSecretSalt: secret,
      })
      return { deposited: deposit.amount!, expectedOut }
    }

    const toWeth = await swap("dai", "weth", FUNDED)
    expect(toWeth.deposited).toBe(toWeth.expectedOut)
    expect(await tokens.weth.getBalance()).toBe(toWeth.deposited)
    expect(await tokens.dai.getBalance()).toBe(0n)

    const back = await swap("weth", "dai", toWeth.deposited)
    expect(back.deposited).toBe(back.expectedOut)
    expect(await tokens.weth.getBalance()).toBe(0n)
    expect(await tokens.dai.getBalance()).toBe(back.deposited)
  } finally {
    await wallet.stop()
  }
}, 1_200_000)
