// The `skyEscrow` rail: a move out burns sUSDS shares through the Sky withdrawal executor into a
// counterfactual escrow, which the relayer runs into the DAI portal. The engine's holding on the
// same shares supersedes it; the rail stays while an account has an open escrow move.
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  assertExecutorServesPortal,
  buildSkyEscrowMove,
  buildSkyEscrowRecoverCall,
  findMoveDeposit,
  isWithdrawalSpent,
  quoteSkyEscrowTip,
  quoteSkyReleaseTip,
  readExecutorSubsidy,
  readSkyFactoryPortals,
  readWithdrawalExecutor,
  SkyTipExceedsFundingError,
  tipsExceedAmount,
} from "@obsidion/sdk"
import type { MoveQuote } from "@obsidion/sdk"
import { predictSkyEscrowAddressLocally, SkyRoute } from "@oxide/experiments/sky/sky_savings.js"
import type { SkyEscrowArgs } from "@oxide/experiments/sky/sky_savings.js"
import { deriveRecoveryCommitment } from "@oxide/oxide-lib/sipa_recovery.js"
import { erc20Abi, erc4626Abi, isAddressEqual, maxUint256 } from "viem"
import type { Address, Hex } from "viem"
import { WalletError } from "../../../engine/errors"
import type { MoveDirection } from "../../../engine/moveTransition"
import { signEscrowRecovery } from "../../../oxide/swapEscrowRecovery"
import type { ReadyHolding } from "../holdings/listHoldings"
import { l1MoveReads, readOnce } from "./moveReads"
import type { MovesL1 } from "./moveReads"
import type { BuiltMove, MoveRoute, MoveRoutes } from "./types"

export interface SkyEscrowRoute extends MoveRoute {
  chainId: number
  factory: Address
  /** The Sky withdrawal executor the burn pays; it redeems the shares to DAI. */
  executor: Address
  /** The base's L2 broadcaster, whose relayer runs the escrow, and the operation executor it runs it on. */
  broadcaster: string
  operationExecutor: Address
  /** The base bridge's withdrawal subsidy, which prices the tips. */
  withdrawalSubsidy: Address
}

/** The escrow's two DAI tips, carried from the quote to the build. */
export interface SkyEscrowQuote extends MoveQuote {
  escrowTips: { release: bigint; escrow: bigint }
}

const same = (a: string, b: string) => isAddressEqual(a as Address, b as Address)

const skyRoute = (direction: MoveDirection) =>
  direction === "in" ? SkyRoute.Stake : SkyRoute.Unstake

const exitOnly = (holding: Pick<ReadyHolding, "featureId">) =>
  new WalletError("holding.exitOnly", `${holding.featureId}: the escrow only moves out`)

function escrowTipsOf(quote: MoveQuote): SkyEscrowQuote["escrowTips"] {
  if (!("escrowTips" in quote)) throw new WalletError("invariant", "the quote is not an escrow's")
  return (quote as SkyEscrowQuote).escrowTips
}

/** The Sky escrow's route module over `l1`. Reads no adapter: the escrow is the whole route. */
export function skyEscrowRoutes(l1: MovesL1): MoveRoutes<SkyEscrowRoute> {
  const bound = new Map<string, Promise<SkyEscrowRoute>>()
  const toAssets = (route: SkyEscrowRoute, shares: bigint) =>
    l1.readContract({
      address: route.deployment.held.token,
      abi: erc4626Abi,
      functionName: "convertToAssets",
      args: [shares],
    })
  const toShares = (route: SkyEscrowRoute, assets: bigint) =>
    l1.readContract({
      address: route.deployment.held.token,
      abi: erc4626Abi,
      functionName: "convertToShares",
      args: [assets],
    })
  const daiBalance = (route: SkyEscrowRoute, escrow: Address) =>
    l1.readContract({
      address: route.deployment.base.token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [escrow],
    })
  const isDeployed = async (escrow: Address) => {
    const code = await l1.getCode({ address: escrow })
    return code !== undefined && code !== "0x"
  }
  return {
    ...l1MoveReads(l1),
    read: (holding) =>
      readOnce(bound, holding.featureId, async () => {
        if (holding.rail !== "skyEscrow") {
          throw new WalletError(
            "holding.noRoute",
            `${holding.featureId} is on the ${holding.rail} rail`,
          )
        }
        const { base, held } = holding
        const factory = holding.escrow.factory as Address
        const { l2Broadcaster, operationExecutor, plainWithdrawalExecutor } = base.tuple
        if (!l2Broadcaster || !operationExecutor || !plainWithdrawalExecutor) {
          throw new WalletError("config.invalid", `${base.portal}: no broadcaster or executor`)
        }
        const [chainId, portals, executor, withdrawalSubsidy, asset] = await Promise.all([
          l1.getChainId(),
          readSkyFactoryPortals(l1, factory),
          readWithdrawalExecutor(l1, holding.escrow.withdrawalExecutor as Address, "sky"),
          readExecutorSubsidy(l1, plainWithdrawalExecutor as Address),
          l1.readContract({
            address: held.underlying as Address,
            abi: erc4626Abi,
            functionName: "asset",
          }),
        ])
        if (!same(portals.daiPortal, base.portal) || !same(portals.sUsdsPortal, held.portal)) {
          throw new WalletError(
            "holding.unsupported",
            `${holding.featureId}: the factory ${factory} moves between ${portals.daiPortal} and ${portals.sUsdsPortal}, not its bridges`,
          )
        }
        assertExecutorServesPortal(executor, held.portal as Address)
        return {
          deployment: {
            base: { portal: base.portal as Address, token: base.underlying as Address },
            held: { portal: held.portal as Address, token: held.underlying as Address, asset },
          },
          chainId,
          factory,
          executor: executor.address,
          broadcaster: l2Broadcaster,
          operationExecutor: operationExecutor as Address,
          withdrawalSubsidy,
        }
      }),
    async quote(route, direction, amount) {
      if (direction !== "out") throw exitOnly({ featureId: route.factory })
      const [value, release] = await Promise.all([
        toAssets(route, amount),
        quoteSkyReleaseTip(l1, route.withdrawalSubsidy, SkyRoute.Unstake),
      ])
      const inShares = async (dai: bigint) => tipsExceedAmount(amount, await toShares(route, dai))
      // The Sky executor takes no fee: the release leaves the escrow the value less its tip.
      const escrowFunding = value - release.relayerTip
      if (escrowFunding <= 0n) throw await inShares(release.relayerTip)
      const tip = await quoteSkyEscrowTip(
        l1,
        {
          skyEscrowFactory: route.factory,
          operationExecutor: route.operationExecutor,
          dai: route.deployment.base.token,
          withdrawalSubsidy: route.withdrawalSubsidy,
        },
        { route: SkyRoute.Unstake, escrowFunding, sender: route.factory },
      ).catch(async (error: unknown) => {
        if (error instanceof SkyTipExceedsFundingError) {
          throw await inShares(release.relayerTip + error.tip.relayerTip)
        }
        throw error
      })
      const net = escrowFunding - tip.relayerTip
      // What lands is exact; the tips read in shares as the rest of the burn, rounded their way.
      const routed = await toShares(route, net)
      const { minPayout, gasUsed, maxFeePerGas, usdPerEth, baseFee, priorityFee } = release
      const quote: SkyEscrowQuote = {
        direction,
        amount,
        proverTip: 0n,
        relayerTip: amount - routed,
        routed,
        conversionFee: 0n,
        conversionOut: net,
        conversionMinOut: 0n,
        expectedOut: net,
        minOut: 0n,
        routeGas: tip.gasUsed,
        minPayout,
        gasUsed,
        maxFeePerGas,
        usdPerEth,
        baseFee,
        priorityFee,
        escrowTips: { release: release.relayerTip, escrow: tip.relayerTip },
      }
      return quote
    },
    build(route, args, quote): BuiltMove {
      if (args.direction !== "out") throw exitOnly({ featureId: route.factory })
      const tips = escrowTipsOf(quote)
      const { factory } = route
      const move = buildSkyEscrowMove({
        factory,
        dai: route.deployment.base.token,
        executor: route.executor,
        withdrawalFee: 0n,
        broadcaster: route.broadcaster,
        route: SkyRoute.Unstake,
        recipientCommitment: args.recipientCommitment,
        recovery: args.recovery,
        nonce: args.nonce,
        escrowTip: tips.escrow,
        releaseTip: tips.release,
      })
      return {
        target: move.escrow,
        executor: route.executor,
        calls: [{ target: factory, call: "deployAndExecute" }],
        payloadBytes: move.options.userPayload.length,
        withdrawal: { escrow: move.options },
        escrow: { factory, address: move.escrow, tip: tips.escrow },
      }
    },
    wrapsNative: async () => false,
    quoteSend: async (_route, holding) => {
      throw new WalletError("holding.noRoute", `${holding.featureId}: the escrow sends nowhere`)
    },
    buildSend: (_route, send) => {
      throw new WalletError("holding.noRoute", `${send.as.featureId}: the escrow sends nowhere`)
    },
    findDeposit: (route, args) => findMoveDeposit(l1, route.deployment, args),
    released: (route, direction, withdrawalId) =>
      isWithdrawalSpent(
        l1,
        { in: route.deployment.base, out: route.deployment.held }[direction].portal,
        withdrawalId,
      ),
    // A run deploys the escrow; a recovery does too, but a recovered move is settled.
    ran: async (_route, move) => !!move.escrow && isDeployed(move.escrow.address),
    owns: (route, burn) => !!burn.escrow && same(burn.escrow.factory, route.factory),
    async recover(route, move, keys, to) {
      if (!move.escrow) throw new WalletError("move.noRecovery", `${move.id} paid no escrow`)
      const { factory, address: escrow } = move.escrow
      const dai = route.deployment.base.token
      const recovery = { account: keys.account, salt: keys.salts.recovery }
      const recoveryCommitment = deriveRecoveryCommitment(
        recovery.salt,
        EthAddress.fromString(recovery.account),
      ).toString() as Hex
      const args: SkyEscrowArgs = {
        route: skyRoute(move.direction),
        recipientCommitment: move.recipientCommitment,
        recoveryCommitment,
        relayerTip: move.escrow.tip,
        nonce: move.nonce,
      }
      if (!same(predictSkyEscrowAddressLocally(factory, args), escrow)) {
        throw new WalletError("move.noRecovery", `${move.id}: these keys do not open its escrow`)
      }
      if ((await daiBalance(route, escrow)) === 0n) {
        throw new WalletError("move.noRecovery", `${move.id}: its escrow holds nothing`)
      }
      const signed = await signEscrowRecovery(
        {
          recovery,
          signAccount: (_account, digest) => keys.sign(digest),
          target: to,
          dai,
          chainId: route.chainId,
          chainNow: async () => (await l1.getBlock()).timestamp,
          reader: { daiBalance: (at) => daiBalance(route, at), isDeployed },
        },
        escrow,
        recoveryCommitment,
        { owner: "move" },
      )
      return buildSkyEscrowRecoverCall({
        deployed: await isDeployed(escrow),
        factory,
        escrow,
        args,
        recovery,
        target: to,
        token: dai,
        ...signed,
      })
    },
    limits: async () => ({ maxDeposit: maxUint256, maxRedeem: maxUint256 }),
    assetsOf: (route, amount) => toAssets(route, amount),
    usdPerAsset: async () => 10n ** 18n,
  }
}
