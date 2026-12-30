// The `executor` rail: a move's burn pays the deployment's `MultiStepExecutor`, which runs the route
// in the burn's release, through the vault into the destination portal.
import type { ExecutorHolding, MultiStepExecutor } from "@obsidion/core/oxide"
import {
  buildMove,
  buildMultiStepRecoverCall,
  buildVaultSwap,
  encodeWithdrawalMemo,
  HOLDING_ADAPTERS,
  OxidePortalAbi,
  quoteMove,
  quoteVaultSwap,
  readHoldingRoute,
  readMultiStepRecoveries,
} from "@obsidion/sdk"
import type { EthUsdSource, HoldingRoute, VaultMoveBurn } from "@obsidion/sdk"
import {
  encodeFunctionData,
  erc20Abi,
  erc4626Abi,
  isAddressEqual,
  zeroHash,
  type Address,
  type Hash,
  type Hex,
} from "viem"
import type { PublicClient } from "viem"
import { WalletError } from "../../../engine/errors"
import { SWAP_ESCROW_RECOVERY_DEADLINE_S } from "../../../oxide/swapEscrowRecovery"
import type { MoveQuote } from "../../../engine/moves/moveTransition"
import { depositBefore, l1MoveReads, movePortals } from "./moveReads"
import type { MoveBurn, MoveOutcome, MoveRoute, ReleasedMove, StartingRoutes } from "./types"

export interface ExecutorRoute extends MoveRoute {
  /** The holding's deployment, with its terms and conversion bound to the executor's adapters. */
  holding: HoldingRoute
  executor: MultiStepExecutor
}

/** The L1 reads the port makes. */
export type ExecutorL1 = Pick<
  PublicClient,
  | "getChainId"
  | "getBlockNumber"
  | "getBlock"
  | "readContract"
  | "multicall"
  | "getContractEvents"
  | "simulateBlocks"
  | "estimateMaxPriorityFeePerGas"
>

export interface ExecutorRoutesDeps {
  l1: ExecutorL1
  /** Prices the relayer's tip. */
  eth: EthUsdSource
}

/** Every vault move's memo is this long, whatever its nonce: it sizes a quote's route. */
const SIZING_MEMO = encodeWithdrawalMemo({ vaultMove: { nonce: zeroHash } })

/**
 * What became of a burn's released funds through the executor. The source portal pays the release
 * to the executor and calls it just before it logs the release, so the executor's work for the
 * withdrawal is what the release's tx logs between that payment and the release. Anyone can submit
 * the release in a tx of their own, deposit to the move's commitment, or call the executor's
 * `recover` with a portal of their own to log `Recovered` for any withdrawal, so nothing outside
 * that call is the move's. A route ends in its deposit into `deposit.portal`: the move's deposit is
 * the last to its commitment inside the call, and what the vault took in or paid out is
 * `vault.token`'s last `vault.event` there before it. A call without that deposit is a recovery of
 * `source.token` only when the executor paid all of it on to one address and did nothing else: that
 * payout is the call's only log, and `recover` logs `Recovered` to the same address right after
 * the release. A route's call logs more than that, and a forged `Recovered` names no payout.
 */
async function releasedFunds(
  l1: ExecutorL1,
  {
    executor,
    withdrawalId,
    release,
    source,
    deposit,
    vault,
  }: ReleasedMove & {
    executor: Address
    source: { portal: Address; token: Address }
    deposit: { portal: Address; recipientCommitment: Hex }
    vault: { token: Address; event: "Deposit" | "Withdraw" }
  },
  signal?: AbortSignal,
): Promise<MoveOutcome | undefined> {
  const { txHash, blockNumber } = release
  const beforeRelease = (log: { transactionHash: Hash; logIndex: number }) =>
    log.transactionHash === txHash && log.logIndex < release.logIndex
  const inBlock = { fromBlock: blockNumber, toBlock: blockNumber }
  signal?.throwIfAborted()
  const transfers = await l1.getContractEvents({
    address: source.token,
    abi: erc20Abi,
    eventName: "Transfer",
    args: { from: [source.portal, executor] },
    ...inBlock,
  })
  const inTx = transfers.filter(beforeRelease)
  const call = inTx.filter(({ args }) => isAddressEqual(args.from!, source.portal)).at(-1)
  if (!call) return undefined
  const { recipientCommitment } = deposit
  const made = await depositBefore(
    l1,
    deposit.portal,
    recipientCommitment,
    release,
    signal,
    call.logIndex,
  )
  if (!made) {
    const payout = inTx.find(({ logIndex }) => logIndex === call.logIndex + 1)
    if (!payout || payout.args.value !== call.args.value) return undefined
    if (release.logIndex !== payout.logIndex + 1) return undefined
    const recoveries = await readMultiStepRecoveries(l1, {
      executor,
      withdrawalId,
      from: blockNumber,
      to: blockNumber,
    })
    signal?.throwIfAborted()
    const recovery = recoveries.find(
      (r) => r.txHash === txHash && r.logIndex === release.logIndex + 1,
    )
    if (!recovery || !isAddressEqual(recovery.recipient, payout.args.to!)) return undefined
    return { kind: "recovered", txHash, to: recovery.recipient, token: source.token, blockNumber }
  }
  const logs = await l1.getContractEvents({
    address: vault.token,
    abi: erc4626Abi,
    eventName: vault.event,
    ...inBlock,
  })
  signal?.throwIfAborted()
  const ran = logs
    .filter(
      (log) => beforeRelease(log) && log.logIndex > call.logIndex && log.logIndex < made.logIndex,
    )
    .at(-1)
  if (ran?.args.assets === undefined) {
    throw new WalletError("move.routeUnread", `no vault event in ${txHash}`)
  }
  return { kind: "ran", assets: ran.args.assets, deposit: made.found }
}

/** The executor rail's port over `deps.l1`. */
export function executorRoutes(
  deps: ExecutorRoutesDeps,
): StartingRoutes<ExecutorHolding, ExecutorRoute, MoveQuote> {
  const { l1 } = deps
  return {
    ...l1MoveReads(l1),
    rail: "executor",

    read: async (holding) => {
      const route = await readHoldingRoute(l1, HOLDING_ADAPTERS, holding)
      const { base, held } = route.deployment
      return {
        base,
        held: { portal: held.portal, token: held.token },
        holding: route,
        executor: holding.executor,
      }
    },

    // The executor charges no fee. The relayer's tip comes off the burn before the route runs.
    quote: async (route, direction, amount) => {
      const quote = await quoteMove(l1, route.holding, {
        direction,
        amount,
        eth: deps.eth,
        recoveryMemo: SIZING_MEMO,
      })
      return {
        routed: quote.routed,
        relayerTip: quote.relayerTip,
        conversionOut: quote.conversionOut,
        conversionMinOut: quote.conversionMinOut,
        expectedOut: quote.expectedOut,
        minOut: quote.minOut,
        withdrawalFee: 0n,
        ...(direction === "out" && quote.routed > 0n
          ? { burnOut: (quote.expectedOut * amount) / quote.routed }
          : {}),
      }
    },

    build: (route, args, quote) => {
      const { operation } = buildMove(route.holding, {
        direction: args.direction,
        minOut: quote.minOut,
        conversionMinOut: quote.conversionMinOut,
        recipientCommitment: args.recipientCommitment,
        from: args.from,
        amount: args.amount,
        proverTip: 0n,
        relayerTip: quote.relayerTip,
        recovery: args.recovery,
        recoveryMemo: encodeWithdrawalMemo({ vaultMove: { nonce: args.nonce } }),
      })
      return {
        rail: "executor",
        destination: movePortals(route, args.direction).destination,
        target: route.holding.deployment.executor,
        withdrawal: { multiStep: { operation, executor: route.executor } },
        releaseTip: quote.relayerTip,
      }
    },

    // A route that cannot run reverts its release, so the withdrawal waits unspent. Recovery
    // releases it to `to` instead, signed for as a Sky escrow's recovery is.
    recover: async (route, move, keys, to, release) => {
      const executor = route.executor.address as Address
      const portals = movePortals(route, move.direction)
      const [args, chainId, block] = await Promise.all([
        release(executor, to),
        l1.getChainId(),
        l1.getBlock({ blockTag: "latest" }),
      ])
      return buildMultiStepRecoverCall({
        executor,
        portal: portals.source,
        chainId: BigInt(chainId),
        release: args,
        recoverySalt: keys.salt.toString(),
        account: keys.account,
        sign: keys.sign,
        recipient: to,
        deadline: block.timestamp + SWAP_ESCROW_RECOVERY_DEADLINE_S,
      })
    },

    // The release runs the route, as a relayer's would; a route that cannot run reverts it.
    releaseCall: async (route, move, release, tipRecipient) => ({
      to: movePortals(route, move.direction).source,
      data: encodeFunctionData({
        abi: OxidePortalAbi,
        functionName: "withdraw",
        args: [await release(route.executor.address as Address, tipRecipient)],
      }),
    }),

    // The route runs in the release, so the outcome sits in the release's tx, whatever the range.
    outcome: (route, move, _range, signal) => {
      const into = move.direction === "in"
      const funds = {
        executor: route.executor.address as Address,
        withdrawalId: move.withdrawalId,
        release: move.release,
        source: into ? route.base : route.held,
        deposit: { portal: move.destination, recipientCommitment: move.recipientCommitment },
        vault: { token: route.held.token, event: into ? "Deposit" : "Withdraw" },
      } as const
      return releasedFunds(l1, funds, signal)
    },

    owns: (route, burn): burn is MoveBurn<"executor"> =>
      burn.rail === "executor" &&
      [route.base.portal, route.held.portal].some((portal) =>
        isAddressEqual(portal, burn.destination),
      ),

    vaultSwap: {
      quote: async (from, to, amount) => {
        const quote = await quoteVaultSwap(l1, from.holding, to.holding, {
          amount,
          eth: deps.eth,
          recoveryMemo: SIZING_MEMO,
        })
        return {
          routed: quote.routed,
          relayerTip: quote.relayerTip,
          conversionOut: quote.assetOut,
          conversionMinOut: quote.assetMinOut,
          expectedOut: quote.expectedOut,
          minOut: quote.minOut,
          withdrawalFee: 0n,
          out: { minOut: quote.redeemMinOut, conversionMinOut: quote.baseMinOut },
        }
      },

      build: (from, to, args, quote) => {
        if (!quote.out) throw new WalletError("invariant", "a swap's quote has no floors out")
        const { operation } = buildVaultSwap(from.holding, to.holding, {
          redeemMinOut: quote.out.minOut,
          baseMinOut: quote.out.conversionMinOut,
          assetMinOut: quote.conversionMinOut,
          minOut: quote.minOut,
          recipientCommitment: args.recipientCommitment,
          from: args.from,
          amount: args.amount,
          proverTip: 0n,
          relayerTip: quote.relayerTip,
          recovery: args.recovery,
          recoveryMemo: encodeWithdrawalMemo({ vaultMove: { nonce: args.nonce } }),
        })
        return {
          rail: "executor",
          destination: to.held.portal,
          target: from.holding.deployment.executor,
          withdrawal: { multiStep: { operation, executor: from.executor } },
          releaseTip: quote.relayerTip,
        }
      },

      outcome: (from, to, move, _range, signal) => {
        const funds = {
          executor: from.executor.address as Address,
          withdrawalId: move.withdrawalId,
          release: move.release,
          source: from.held,
          deposit: { portal: to.held.portal, recipientCommitment: move.recipientCommitment },
          vault: { token: to.held.token, event: "Deposit" },
        } as const
        return releasedFunds(l1, funds, signal)
      },

      owns: (from, to, burn): burn is MoveBurn<"executor"> =>
        burn.rail === "executor" &&
        !isAddressEqual(from.held.portal, to.held.portal) &&
        isAddressEqual(burn.destination, to.held.portal),
    },

    assetsOf: (route, amount) => route.holding.terms.reader.convertToAssets(amount),
  }
}

/** The account's vault move burns as the engine reads them, each stamped with its L2 block's time. */
export async function executorMoveBurns(
  scan: { burns: readonly VaultMoveBurn[]; unread: readonly string[] },
  blockTimestampMs: (blockNumber: number) => Promise<number | undefined>,
): Promise<{ burns: MoveBurn<"executor">[]; unread: boolean }> {
  const burns = await Promise.all(
    scan.burns.map(async (burn): Promise<MoveBurn<"executor">> => {
      const timestampMs = await blockTimestampMs(burn.blockNumber)
      if (timestampMs === undefined)
        throw new WalletError("scan.incomplete", `L2 block ${burn.blockNumber} unread`)
      return {
        rail: "executor",
        destination: burn.destination,
        txHash: burn.txHash,
        timestampMs,
        withdrawalId: burn.withdrawalId,
        amount: burn.amount,
        nonce: burn.nonce,
        recipientCommitment: burn.recipientCommitment,
      }
    }),
  )
  return { burns, unread: scan.unread.length > 0 }
}
