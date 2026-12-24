// The executor's port: a move's burn pays the deployment's `MultiStepExecutor`, which runs the route
// in the burn's release, through the vault into the destination portal. It also reads what became of
// the Sky moves older builds ran through escrows.
import type { Holding, MultiStepExecutor } from "@obsidion/core/oxide"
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
  readSkyEscrowOutcome,
} from "@obsidion/sdk"
import type { HoldingRoute, VaultMoveBurn } from "@obsidion/sdk"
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
import { RECOVERY_DEADLINE_S } from "../../../oxide/executorRecovery"
import { isSkyHolding } from "../../../engine/balances/holdings"
import type { MoveQuote, MoveRecord } from "../../../engine/moves/moveTransition"
import { depositBefore, l1MoveReads, movePortals } from "./moveReads"
import type {
  BlockRange,
  MoveBurn,
  MoveOutcome,
  MoveRoute,
  MoveRoutes,
  ReleasedMove,
} from "./types"

export interface ExecutorRoute extends MoveRoute {
  /** The holding's deployment, with its terms and conversion bound to the executor's adapters. */
  holding: HoldingRoute
  executor: MultiStepExecutor
  /** The holding is Sky's: the moves older builds ran through escrows are its own. */
  sky: boolean
}

/** A move's quote on the executor, with the fee its burn pays. */
export interface ExecutorQuote extends MoveQuote {
  /** What the burn pays its source's fee jar, in the burned token. */
  fee: bigint
}

/** The L1 reads the port makes. */
export type ExecutorL1 = Pick<
  PublicClient,
  | "getChainId"
  | "getBlockNumber"
  | "getBlock"
  | "getCode"
  | "readContract"
  | "getContractEvents"
  | "simulateBlocks"
>

export interface ExecutorRoutesDeps {
  l1: ExecutorL1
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

/**
 * What became of what `move`'s release paid its `skyEscrow`. The escrow's run logs right after the
 * deposit it makes, so the move's is the last to its commitment before that log in the run's tx.
 *
 * Remove it with this rollup: until then a fresh device may find a deposit of an escrow that nobody
 * claimed. `escrowDeployed`, `ExecutorRoute.sky`, the `skyEscrow` of a move and the sdk's
 * `readSkyEscrowOutcome` go with it. The sdk's `readSkyEscrowMove` stays while an upgrade needs it.
 */
async function skyEscrowOutcome(
  l1: ExecutorL1,
  route: MoveRoute,
  move: Pick<MoveRecord, "direction" | "recipientCommitment"> & ReleasedMove,
  escrow: Address,
  range: BlockRange,
  signal?: AbortSignal,
): Promise<MoveOutcome | undefined> {
  signal?.throwIfAborted()
  const { token } = route.base
  const search = { fromBlock: range.from, toBlock: range.to, release: move.release }
  const found = await readSkyEscrowOutcome(l1, { escrow, token, ...search })
  signal?.throwIfAborted()
  if (!found) return undefined
  const { txHash, blockNumber } = found
  if (found.kind === "recovered")
    return { kind: "recovered", txHash, to: found.to, token, blockNumber }
  const { destination } = movePortals(route, move.direction)
  const made = await depositBefore(l1, destination, move.recipientCommitment, found, signal)
  // A run always deposits: a node that answers without the log is read again on a later pass.
  if (!made) throw new WalletError("move.routeUnread", `no deposit in ${txHash}`)
  return { kind: "ran", assets: found.assets, deposit: made.found }
}

/** The executor's port over `deps.l1`. */
export function executorRoutes(
  deps: ExecutorRoutesDeps,
): MoveRoutes<Holding, ExecutorRoute, ExecutorQuote> {
  const { l1 } = deps
  return {
    ...l1MoveReads(l1),
    read: async (holding) => {
      const route = await readHoldingRoute(l1, HOLDING_ADAPTERS, holding)
      const { base, held } = route.deployment
      return {
        base,
        held: { portal: held.portal, token: held.token },
        holding: route,
        executor: holding.executor,
        sky: isSkyHolding(holding),
      }
    },

    // The move's fee comes off the burn before the route runs.
    quote: async (route, direction, amount) => {
      const quote = await quoteMove(l1, route.holding, {
        direction,
        amount,
        recoveryMemo: SIZING_MEMO,
      })
      return {
        routed: quote.routed,
        relayerTip: 0n,
        fee: quote.fee,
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
      const { operation, measured } = buildMove(route.holding, {
        direction: args.direction,
        minOut: quote.minOut,
        conversionMinOut: quote.conversionMinOut,
        recipientCommitment: args.recipientCommitment,
        from: args.from,
        amount: args.amount,
        proverTip: 0n,
        fee: quote.fee,
        recovery: args.recovery,
        recoveryMemo: encodeWithdrawalMemo({ vaultMove: { nonce: args.nonce } }),
      })
      return {
        target: route.holding.deployment.executor,
        withdrawal: { multiStep: { operation, executor: route.executor, measured } },
        fee: quote.fee,
      }
    },

    // A route that cannot run reverts its release, so the withdrawal waits unspent. Recovery
    // releases it to `to` instead.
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
        deadline: block.timestamp + RECOVERY_DEADLINE_S,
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

    // The route runs in the release, so the outcome sits in the release's tx, whatever the range. Only
    // an older build's escrow runs in a tx of its own.
    outcome: (route, move, range, signal) => {
      const { skyEscrow } = move
      if (skyEscrow) return skyEscrowOutcome(l1, route, move, skyEscrow, range, signal)
      const into = move.direction === "in"
      const funds = {
        executor: route.executor.address as Address,
        withdrawalId: move.withdrawalId,
        release: move.release,
        source: into ? route.base : route.held,
        deposit: {
          portal: movePortals(route, move.direction).destination,
          recipientCommitment: move.recipientCommitment,
        },
        vault: { token: route.held.token, event: into ? "Deposit" : "Withdraw" },
      } as const
      return releasedFunds(l1, funds, signal)
    },

    escrowDeployed: async (escrow) => (await l1.getCode({ address: escrow })) !== undefined,

    // An escrow's burn does not name its portal, and only Sky's moves ran through one.
    owns: (route, burn) => {
      const { skyEscrow, destination } = burn
      if (skyEscrow) return route.sky
      return [route.base.portal, route.held.portal].some((p) => isAddressEqual(p, destination))
    },

    vaultSwap: {
      quote: async (from, to, amount) => {
        const quote = await quoteVaultSwap(l1, from.holding, to.holding, {
          amount,
          recoveryMemo: SIZING_MEMO,
        })
        return {
          routed: quote.routed,
          relayerTip: 0n,
          fee: quote.fee,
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
        const { operation, measured } = buildVaultSwap(from.holding, to.holding, {
          redeemMinOut: quote.out.minOut,
          baseMinOut: quote.out.conversionMinOut,
          assetMinOut: quote.conversionMinOut,
          minOut: quote.minOut,
          recipientCommitment: args.recipientCommitment,
          from: args.from,
          amount: args.amount,
          proverTip: 0n,
          fee: quote.fee,
          recovery: args.recovery,
          recoveryMemo: encodeWithdrawalMemo({ vaultMove: { nonce: args.nonce } }),
        })
        return {
          target: from.holding.deployment.executor,
          withdrawal: { multiStep: { operation, executor: from.executor, measured } },
          fee: quote.fee,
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

      owns: (from, to, { destination }) =>
        destination !== undefined &&
        !isAddressEqual(from.held.portal, to.held.portal) &&
        isAddressEqual(destination, to.held.portal),
    },

    assetsOf: (route, amount) => route.holding.terms.reader.convertToAssets(amount),
  }
}

/** The account's move burns as the engine reads them, each stamped with its L2 block's time. */
export async function executorMoveBurns(
  scan: { burns: readonly VaultMoveBurn[]; unread: readonly string[] },
  blockTimestampMs: (blockNumber: number) => Promise<number | undefined>,
): Promise<{ burns: MoveBurn[]; unread: boolean }> {
  const burns = await Promise.all(
    scan.burns.map(async ({ blockNumber, ...burn }): Promise<MoveBurn> => {
      const timestampMs = await blockTimestampMs(blockNumber)
      if (timestampMs === undefined)
        throw new WalletError("scan.incomplete", `L2 block ${blockNumber} unread`)
      return { ...burn, timestampMs }
    }),
  )
  return { burns, unread: scan.unread.length > 0 }
}
