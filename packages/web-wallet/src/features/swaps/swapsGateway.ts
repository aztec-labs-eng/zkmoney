/**
 * Swaps between the account's bridges, for the browser: the pinned deployment's swap feature composed over the rails
 * a withdrawal uses. A swap burns into the source bridge's MultiStepExecutor through `runBurn`; the relayer finalizes
 * it on L1, where it swaps and deposits into the destination bridge; the settle pass claims that deposit.
 */
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import {
  PAR_TIP_TOKEN,
  nextOperationId,
  quoteBridgeSwapTip,
  readWithdrawalFee,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
  type TipTokenPrice,
  type TokenService,
} from "@obsidion/sdk"
import {
  buildSwap,
  isSwapPending,
  quoteSwap,
  resolveBridgeSwaps,
  settleSwap,
  swapAsset,
  WalletSyncCoordinator,
  type BridgeSwaps,
  type SwapMove,
  type SwapMoveStorage,
  type SwapQuote,
  type WalletSwapFee,
} from "@obsidion/front-core"
import { PlainWithdrawalSubsidyAbi } from "@oxide/l1-contracts"
import { formatUnits, type Address } from "viem"
import { getConfig, type WebWalletConfig } from "../../config/env"
import {
  ASSET_TUPLE_TIMEOUT_MS,
  getOxideDeployment,
  getOxideTuple,
  l1PublicClient,
  oxideProfileKey,
} from "../../config/oxideTuple"
import { withTimeout } from "../../lib/withTimeout"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { assertWithinWithdrawalLimit } from "../limits/withdrawalLimit"
import { claimSponsorContext } from "../onboarding/claimSponsorship"
import { RAIL_REGISTERED } from "../onboarding/rails"
import { runOperation, type OperationHandle } from "../operations/operations"
import {
  getWithdrawalStore,
  noteSponsoredMine,
  ownSwapRecoverer,
  runBurn,
  withdrawalOptions,
} from "../withdraw/withdrawGateway"
import { teeSignerOfToken, txAmountCap } from "../token/oxideToken"
import { l2TokenService } from "../token/l2TokenService"
import { getSwapMoveStore } from "./swapMoveStore"

/**
 * The wallet's cut of each swap. Zero until the business sets a rate and a recipient; the quote and the payload carry
 * it as a fixed transfer when it is set.
 */
export const WALLET_SWAP_FEE: WalletSwapFee = { bps: 0n }

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

let cached: { key: string; swaps: Promise<BridgeSwaps | undefined> } | undefined

/**
 * Swaps on the pinned deployment, where its swap feature binds the pinned bridge (the one Main holds). Read once per
 * profile; a failed read is not sticky.
 */
export function getBridgeSwaps(config: WebWalletConfig): Promise<BridgeSwaps | undefined> {
  const key = oxideProfileKey(config)
  if (cached?.key !== key) {
    const read = async () => {
      const [{ deployment }, pinned] = await Promise.all([
        getOxideDeployment(config),
        getOxideTuple(config),
      ])
      const found = resolveBridgeSwaps(deployment)
      if (!found) return undefined
      if (!found.assets.some((asset) => sameAddress(asset.portal, pinned.portal))) {
        console.warn(`[swaps] the swap feature does not bind the pinned portal ${pinned.portal}`)
        return undefined
      }
      return {
        ...found,
        assets: found.assets.map((asset) =>
          sameAddress(asset.portal, pinned.portal) ? { ...asset, tuple: pinned } : asset,
        ),
      }
    }
    const swaps = withTimeout(read(), ASSET_TUPLE_TIMEOUT_MS)
    cached = { key, swaps }
    swaps.catch(() => {
      if (cached?.swaps === swaps) cached = undefined
    })
  }
  return cached.swaps
}

export interface SwapDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  contractService: ContractService
  /** Main's token service. */
  tokenService: TokenService
}

export type SwapStage = "building" | "proving" | "submitting"

export interface SwapBalance {
  role: string
  symbol: string
  decimals: number
  balance: bigint
}

export interface SwapSource {
  swaps: BridgeSwaps
  moves: SwapMoveStorage
  balances: () => Promise<SwapBalance[]>
  quote: (from: string, to: string, amount: bigint) => Promise<SwapQuote>
  swap: (
    from: string,
    to: string,
    amount: bigint,
    onStage: (stage: SwapStage) => void,
  ) => Promise<SwapMove>
  settle: () => Promise<void>
}

/** The quote went up since the review: the sheet shows the new figures to confirm. */
export class SwapQuoteChangedError extends Error {
  constructor(readonly quote: SwapQuote) {
    super(
      "The rate or the fees changed since your review. Check the new figures and confirm again.",
    )
  }
}

/** A WETH bridge pays its tip in WETH, which is worth the ETH it wraps. */
const tipTokenOf = (role: string, ethUsdFeed: Address): TipTokenPrice =>
  role === "weth" ? { kind: "feed", feed: ethUsdFeed, decimals: 18 } : PAR_TIP_TOKEN

export function createSwapSource(deps: SwapDeps, swaps: BridgeSwaps): SwapSource {
  const config = getConfig()
  const client = l1PublicClient(config)
  const moves = getSwapMoveStore()
  // Main's own token service holds the pinned bridge; every other bridge gets one of its own.
  const tokenOf = async (role: string): Promise<TokenService> => {
    const { tuple } = swapAsset(swaps, role)
    return sameAddress(tuple.portal, (await getOxideTuple(config)).portal)
      ? deps.tokenService
      : l2TokenService(deps.wallet, deps.account, tuple.l2Token)
  }
  const fees = new Map<string, Promise<bigint>>()
  const executorFee = (executor: Address) => {
    let fee = fees.get(executor)
    if (!fee) {
      fee = readWithdrawalFee(client, EthAddress.fromString(executor))
      fees.set(executor, fee)
      fee.catch(() => fees.delete(executor))
    }
    return fee
  }
  const relayerTip = async (role: string) => {
    const { tuple } = swapAsset(swaps, role)
    const ethUsdFeed = (await client.readContract({
      address: tuple.withdrawalSubsidy as Address,
      abi: PlainWithdrawalSubsidyAbi,
      functionName: "PRICE_FEED",
    })) as Address
    return (await quoteBridgeSwapTip(client, { ethUsdFeed, token: tipTokenOf(role, ethUsdFeed) }))
      .relayerTip
  }
  const reviewed = new Map<string, SwapQuote>()
  const quote = async (from: string, to: string, amount: bigint) => {
    const result = await quoteSwap(
      { client, swaps, executorFee, relayerTip, walletFee: WALLET_SWAP_FEE },
      from,
      to,
      amount,
    )
    reviewed.set(`${from}:${to}:${amount}`, result)
    return result
  }

  const balances = async () =>
    Promise.all(
      swaps.assets.map(async ({ role }) => {
        const token = await tokenOf(role)
        const [info, balance] = await Promise.all([
          token.fetchTokenInformation(),
          token.getBalance(),
        ])
        return { role, symbol: info.symbol, decimals: info.decimals, balance }
      }),
    )

  const swapFlow = async (
    op: OperationHandle,
    from: string,
    to: string,
    amount: bigint,
    onStage: (stage: SwapStage) => void,
  ): Promise<SwapMove> => {
    onStage("building")
    const source = swapAsset(swaps, from)
    const sourceToken = await tokenOf(from)
    if (sourceToken !== deps.tokenService)
      sourceToken.setTeeSigner(await teeSignerOfToken(source.tuple.l2Token))
    assertWithinWithdrawalLimit(amount, await txAmountCap(client, source.portal))
    if ((await sourceToken.getBalance()) < amount) throw new Error("Balance not enough")
    const confirmed = reviewed.get(`${from}:${to}:${amount}`)
    const priced = await quote(from, to, amount)
    if (confirmed && priced.minOut < confirmed.minOut) throw new SwapQuoteChangedError(priced)
    const recoverer = await ownSwapRecoverer(await getOxideTuple(config))
    const build = await buildSwap(
      {
        swaps,
        masterSecret: recoverer.secret,
        recipient: deps.account.getAddress(),
        recoveryAccount: recoverer.account,
      },
      priced,
    )
    const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
    const [token, destination] = await Promise.all([
      sourceToken.fetchTokenInformation(),
      tokenOf(to).then((service) => service.fetchTokenInformation()),
    ])
    const depositScanFrom = (await client.getBlockNumber()).toString()
    const moveOf = (localId: string, startTime: number): SwapMove => ({
      withdrawalLocalId: localId,
      from,
      to,
      nonce: build.nonce,
      recipientCommitment: build.recipientCommitment,
      destinationPortal: build.destinationPortal,
      amount: amount.toString(),
      expectedOut: priced.expectedOut.toString(),
      minOut: priced.minOut.toString(),
      startTime,
      depositScanFrom,
      depositScanFloor: depositScanFrom,
    })
    let seeded: string | undefined
    const { record, result } = await runBurn({
      op,
      wallet: deps.wallet,
      record: {
        recipient: build.destinationPortal,
        recipientProvenance: "saved-recipient",
        recipientAlias: `Swap to ${destination.symbol}`,
        amount: formatUnits(amount, token.decimals),
        rawAmount: amount.toString(),
        relayerTip: priced.relayerTip.toString(),
        ...(priced.withdrawalFee ? { withdrawalFee: priced.withdrawalFee.toString() } : {}),
        tokenSymbol: token.symbol,
        tokenDecimals: token.decimals,
        phase: "submitting",
        startTime: Date.now(),
        deployment: {
          portal: source.portal,
          l2Token: source.tuple.l2Token,
          executor: source.executor,
        },
      },
      onSeeded: async (seed) => {
        seeded = seed.localId
        await moves.put(moveOf(seed.localId, seed.startTime))
      },
      burn: () => {
        onStage("proving")
        return sourceToken.exitToL1PrivateSponsored(
          EthAddress.fromString(build.destinationPortal),
          amount.toString(),
          sponsor,
          {
            operationId: op.operationId,
            userAccount: deps.account,
            useRawAmount: true,
            withdrawal: { ...withdrawalOptions(source.tuple), multiStep: build.multiStep },
          },
        )
      },
    }).catch(async (err: unknown) => {
      if (seeded) await moves.remove(seeded)
      throw err
    })
    const move =
      moves.get(record.localId) ?? (await moves.put(moveOf(record.localId, record.startTime)))
    if (!result) return move
    onStage("submitting")
    noteSponsoredMine(deps, sponsor, "swap")
    return move
  }

  const swap: SwapSource["swap"] = (from, to, amount, onStage) =>
    runOperation(
      {
        operationId: nextOperationId("withdraw"),
        flow: "swap",
        summary: `${from.toUpperCase()} to ${to.toUpperCase()}`,
      },
      (op) => swapFlow(op, from, to, amount, onStage),
    )

  let waitingForKey = false
  const settle = async () => {
    const masterSecret = await getAuthService().getSecretKey()
    if (!masterSecret) {
      if (!waitingForKey) console.info("[swaps] settle pass waits for the unlocked key")
      waitingForKey = true
      return
    }
    waitingForKey = false
    await moves.load()
    const failed = new Set(
      getWithdrawalStore()
        .list()
        .filter((burn) => burn.phase === "failed")
        .map((burn) => burn.localId),
    )
    let stored = false
    for (const move of moves.list()) {
      if (!isSwapPending(move) || failed.has(move.withdrawalLocalId)) continue
      try {
        const result = await settleSwap(move, {
          publicClient: client,
          masterSecret,
          recipient: deps.account.getAddress(),
          destination: async (portal) => {
            const asset = swaps.assets.find((candidate) => sameAddress(candidate.portal, portal))
            if (!asset) throw new Error(`No swap bridge has the portal ${portal}`)
            return {
              fromBlock: BigInt(asset.tuple.deployedAtBlock ?? 0),
              claimer: await tokenOf(asset.role),
            }
          },
        })
        if (result.move !== move) await moves.put(result.move)
        if (result.claimError)
          console.warn(
            `[swaps] claim for swap ${move.withdrawalLocalId} refused:`,
            result.claimError,
          )
        stored ||= !!result.stored
      } catch (err) {
        console.warn(`[swaps] settling swap ${move.withdrawalLocalId} failed:`, err)
      }
    }
    if (stored) WalletSyncCoordinator.refreshBalance()
  }

  return { swaps, moves, balances, quote, swap, settle }
}
