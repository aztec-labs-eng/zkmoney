// The `skyEscrow` rail: a move's burn pays a counterfactual Sky escrow DAI, and Main's relayer runs
// the escrow into the destination portal: the sUSDS one moving in (stake), the DAI one moving out
// (unstake).
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  readExecutorPortal,
  readSkyEscrowOutcome,
  readWithdrawalExecutor,
  recoverSkyEscrowBurns,
} from "@obsidion/sdk"
import type { SwapRecovery, WithdrawalExecutor, WithdrawEventSource } from "@obsidion/sdk"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import { erc20Abi, erc4626Abi, getAddress, isAddressEqual } from "viem"
import type { Address, Hex, PublicClient } from "viem"
import { WalletError } from "../../../engine/errors"
import type { MoveDirection, MoveQuote } from "../../../engine/moves/moveTransition"
import { signEscrowRecovery } from "../../../oxide/swapEscrowRecovery"
import { escrowRecoverCall, escrowRunCall, type SkyLeg } from "../bridge/escrowLeg"
import { skyEscrow, skyLeg, skyRoute } from "../bridge/skyEscrowLeg"
import { depositBefore, l1MoveReads, movePortals } from "./moveReads"
import { readSkyFactoryPortals } from "./skyFactoryPortals"
import type { MoveBurn, MoveRoute, MoveRoutes, RouteHolding } from "./types"

/**
 * Sky savings moves an older build ran through escrows of `factory`: the rail settles, replays,
 * runs and recovers them, and starts none.
 */
export type SkyEscrowHolding = RouteHolding & {
  rail: "skyEscrow"
  escrow: { factory: string; withdrawalExecutor: string }
}

export interface SkyEscrowRoute extends MoveRoute {
  chainId: number
  factory: Address
}

/** The L1 reads the port makes. */
export type SkyEscrowL1 = Pick<
  PublicClient,
  "getChainId" | "getBlockNumber" | "getBlock" | "getCode" | "readContract" | "getContractEvents"
>

export interface SkyEscrowRoutesDeps {
  l1: SkyEscrowL1
  /** A recovery's 32 random nonce bytes. */
  nonce?: () => Uint8Array
}

/** An L1 failure while a route is read, under a code; a `WalletError` keeps its own. */
function routeUnread(error: unknown): never {
  if (error instanceof WalletError) throw error
  throw new WalletError("move.routeUnread", undefined, { cause: error })
}

/** The Sky escrow rail's port over `deps.l1`. */
export function skyEscrowRoutes(
  deps: SkyEscrowRoutesDeps,
): MoveRoutes<SkyEscrowHolding, SkyEscrowRoute, MoveQuote> {
  const { l1 } = deps
  const vault = (
    route: MoveRoute,
    functionName: "convertToAssets" | "convertToShares",
    amount: bigint,
  ) => l1.readContract({ address: route.held.token, abi: erc4626Abi, functionName, args: [amount] })

  async function readRoute(holding: SkyEscrowHolding): Promise<SkyEscrowRoute> {
    const { base, held } = holding
    const factory = getAddress(holding.escrow.factory)
    const [chainId, factoryPortals] = await Promise.all([
      l1.getChainId(),
      readSkyFactoryPortals(l1, factory),
    ])
    const route = {
      base: { portal: getAddress(base.portal), token: getAddress(base.underlying) },
      held: { portal: getAddress(held.portal), token: getAddress(held.underlying) },
    }
    const served = [
      [factoryPortals.daiPortal, route.base.portal],
      [factoryPortals.sUsdsPortal, route.held.portal],
    ] as const
    if (served.some(([portal, bridge]) => !isAddressEqual(portal, bridge)))
      throw new WalletError("move.routeMismatch", holding.id)
    return { ...route, chainId, factory }
  }

  return {
    ...l1MoveReads(l1),
    rail: "skyEscrow",

    read: (holding) => readRoute(holding).catch(routeUnread),

    // The escrow's first run or recovery after the release is the move's, and the run's deposit
    // is its tx's last portal deposit to the move's commitment before the run's log. Only a
    // recovery of the DAI `recover` takes back is the move's.
    outcome: async (route, move, range, signal) => {
      signal?.throwIfAborted()
      const found = await readSkyEscrowOutcome(l1, {
        escrow: move.escrow.address,
        fromBlock: range.from,
        toBlock: range.to,
        release: move.release,
        token: route.base.token,
      })
      signal?.throwIfAborted()
      if (found?.kind === "ran") {
        const { destination } = movePortals(route, move.direction)
        const made = await depositBefore(l1, destination, move.recipientCommitment, found, signal)
        const deposit = made?.found
        // A run always deposits: a node that answers without the log is read again next pass.
        if (!deposit) throw new WalletError("move.routeUnread", `no deposit in ${found.txHash}`)
        return { kind: "ran", assets: found.assets, deposit }
      }
      if (!found) return undefined
      const [back] = found.recoveries
      return (
        back && {
          kind: "recovered",
          txHash: back.txHash,
          to: back.to,
          token: back.token,
          blockNumber: back.blockNumber,
        }
      )
    },

    owns: (route, burn): burn is MoveBurn<"skyEscrow"> =>
      burn.rail === "skyEscrow" && isAddressEqual(burn.escrow.factory, route.factory),

    // Before its run, either route's escrow holds DAI: the Sky executor pays an unstake's release
    // in DAI. One that holds none, unpaid yet or emptied, is refused before the account signs.
    recover: async (route, move, keys, to) => {
      const { address: escrow } = move.escrow
      const recovery = { salt: keys.salt, account: keys.account }
      const leg = moveLeg(move, keys)
      const token = route.base.token
      const reader = {
        tokenBalance: (erc20: Address, holder: Address) =>
          l1.readContract({
            address: erc20,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [holder],
          }),
        isDeployed: async (address: Address) => {
          const code = await l1.getCode({ address })
          return code !== undefined && code !== "0x"
        },
      }
      const [balance, deployed] = await Promise.all([
        reader.tokenBalance(token, escrow),
        reader.isDeployed(escrow),
      ])
      if (balance === 0n) throw new WalletError("move.escrowEmpty", move.id)
      const signed = await signEscrowRecovery(
        {
          reader,
          recovery,
          signAccount: (_account, digest) => keys.sign(digest),
          target: to,
          chainId: route.chainId,
          makeNonce: deps.nonce,
          chainNow: async () => (await l1.getBlock({ blockTag: "latest" })).timestamp,
        },
        escrow,
        leg.recoveryCommitment,
        token,
        { owner: "move" },
      )
      return escrowRecoverCall(leg, {
        deployed,
        recovery,
        target: to,
        token,
        ...signed,
      })
    },

    run: async (route, move, keys) => {
      const leg = moveLeg(move, keys)
      const held = await l1.readContract({
        address: route.base.token,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [move.escrow.address],
      })
      if (held === 0n) throw new WalletError("move.escrowRan", move.id)
      return escrowRunCall(leg)
    },

    assetsOf: (route, amount) => vault(route, "convertToAssets", amount),
  }
}

/** The leg of a move's escrow; an escrow nobody ran is deployed from its args, so they must derive its address. */
function moveLeg(
  move: { id: string; direction: MoveDirection; recipientCommitment: Hex; nonce: Hex } & {
    escrow: { factory: Address; address: Address; tip: bigint }
  },
  keys: SwapRecovery,
): SkyLeg {
  const { factory, address, tip } = move.escrow
  const leg = skyLeg(factory, address, {
    route: skyRoute(move.direction),
    recipientCommitment: move.recipientCommitment,
    recoveryCommitment: deriveRecoveryCommitment(
      keys.salt,
      EthAddress.fromString(keys.account),
    ).toString() as Hex,
    relayerTip: tip,
    nonce: move.nonce,
  })
  if (!isAddressEqual(skyEscrow.predict(factory, leg.args), address))
    throw new WalletError("move.recoveryKeysMismatch", move.id)
  return leg
}

/**
 * The executor terms a portal's withdrawal source reads. An executor of a held portal reads as a
 * Sky withdrawal executor, retired ones included: it has no `FEE`, so read as plain, the source
 * would drop its moves out.
 */
export function skyEscrowExecutors(
  reads: {
    portalOf: (executor: Address) => Promise<Address>
    executor: (address: Address, kind: "sky" | "plain") => Promise<WithdrawalExecutor>
  },
  holdings: readonly Pick<SkyEscrowHolding, "held">[],
): (address: Address) => Promise<WithdrawalExecutor> {
  return async (address) => {
    const portal = await reads.portalOf(address)
    const held = holdings.some((h) => isAddressEqual(portal, h.held.portal as Address))
    return reads.executor(address, held ? "sky" : "plain")
  }
}

/** `skyEscrowExecutors`' reads, straight from L1. */
export const l1ExecutorReads = (l1: Pick<PublicClient, "readContract">) => ({
  portalOf: (executor: Address) => readExecutorPortal(l1, executor),
  executor: (address: Address, kind: "sky" | "plain") => readWithdrawalExecutor(l1, address, kind),
})

/**
 * The account's burns through `source`'s portal into an escrow of one of `factories`, in L2 blocks
 * `[fromBlock, toBlockExclusive)`, as a replay reads them. `unread`: a burn this read could
 * not read, which a later pass reads.
 */
export async function skyEscrowMoveBurns(
  source: Pick<WithdrawEventSource, "scanWithdrawals" | "blockTimestampMs">,
  args: { factories: readonly Address[]; fromBlock: number; toBlockExclusive: number },
): Promise<{ burns: MoveBurn<"skyEscrow">[]; unread: boolean }> {
  const { burns, unread } = await recoverSkyEscrowBurns(source, args)
  const read = await Promise.all(
    burns.map(async (burn): Promise<MoveBurn<"skyEscrow">> => {
      const timestampMs = await source.blockTimestampMs(burn.blockNumber)
      if (timestampMs === undefined)
        throw new WalletError("scan.incomplete", `L2 block ${burn.blockNumber} unread`)
      const { sky } = burn
      return {
        rail: "skyEscrow",
        escrow: { factory: sky.factory, address: burn.l1Recipient, tip: sky.relayerTip },
        txHash: burn.txHash,
        timestampMs,
        withdrawalId: burn.withdrawalId,
        amount: burn.amount,
        nonce: sky.nonce,
        recipientCommitment: sky.recipientCommitment,
      }
    }),
  )
  return { burns: read, unread }
}
