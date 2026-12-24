import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import {
  plainPayoutRelease,
  withdrawalGasLimit,
  type MeasuredRelease,
} from "@obsidion/l1-contracts/relay_gas.js"
import type { ContractService } from "@obsidion/contracts"
import { WalletError } from "@obsidion/core/errors"
import type { MultiStepExecutor } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { PortalDomain } from "@oxide/oxide-lib/types.js"
import { getAddress, isAddressEqual, type Address } from "viem"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type { WithdrawOperation } from "../../oxide/withdrawal/walletWithdrawals.js"
import { buildExecutorPayout, type ExecutorRail } from "../../oxide/withdrawal/executorPayout.js"
import { assertRouteOnExecutor } from "../../oxide/holdings/holdingDeployment.js"
import type { RelayQuote, RelaySponsor } from "../../relay/sponsoredRelays.js"
import {
  planWithdrawalRelease,
  type ReleasedWithdrawal,
  type ReleaseTerms,
  type WithdrawalRelease,
} from "./withdrawalRelease.js"

export type WithdrawalDeployment = Pick<
  OxideEnvTuple,
  "portal" | "token" | "l2Token" | "feeJar" | "oxideWithdrawer"
>

/**
 * A burn that runs a route: a vault move `buildMove` built, a bridge-out `buildExecutorBridgeOut` built, an unwrap
 * `buildExecutorUnwrap` built, an ETH swap `buildExecutorSwap` built, or a swapped payout
 * `buildSwappedExecutorPayout` built. It pays `operation`'s executor, the deployment's `MultiStepExecutor`, which the
 * burn's recipient names, under a route through `executor`'s adapters and to the deployment's fee jar. Its memo names
 * which of them the route is. A payout's route may also pay `recipient` straight from the executor.
 */
export interface RouteBurn {
  operation: WithdrawOperation
  executor: MultiStepExecutor
  recipient?: Address
  /** The release its route was measured as. Undefined takes the gas limit's cap. */
  measured: MeasuredRelease | undefined
}

/** What a burn's release request is built from, read when the burn is planned. */
export interface ReleaseOffer {
  /** The L1 fees and the chain time the request is priced and dated at. */
  quote: RelayQuote
  /** The domain of the burned token's portal, as the portal reports it. */
  domain: PortalDomain
  latency?: ReleaseTerms["latency"]
}

/** How a burn settles on the deployment's `MultiStepExecutor`. */
export type WithdrawalOptions = {
  /** The source deployment. Absent: the contract service's current tuple. */
  tuple?: WithdrawalDeployment
  release: ReleaseOffer
} & (
  | { multiStep: RouteBurn; executorPayout?: never }
  /** A burn to its recipient, in the burned token. */
  | { executorPayout: ExecutorRail; multiStep?: never }
)

/** Where a burn settles and what it commits to; the burn itself is a direct withdraw or a nested one. */
export interface PlannedPayout {
  /** The executor the burn pays. */
  executor: EthAddress
  /** The user payload the burn commits to: the route the executor runs. */
  userPayload: Buffer
  /** The request the burn's tx makes, so a relayer releases the burn. */
  release: WithdrawalRelease
  /** The burn's recovery memo, so a rescan rebuilds its record. */
  memo: Buffer
}

/** What a burn moves: `proverTip` defaults to zero. */
export interface PlannedBurn {
  from: AztecAddress
  recipient: EthAddress
  amount: bigint
  proverTip?: bigint
}

/**
 * Plan a burn of `amount` from `from`, and the release request the same tx makes on `sponsor`'s rail. It settles into
 * the deployment's `MultiStepExecutor`: `multiStep` runs its route, and `executorPayout` pays `recipient`.
 */
export async function planPayout(
  wallet: ObsidionWallet,
  service: ContractService,
  token: AztecAddress,
  burn: PlannedBurn,
  options: WithdrawalOptions,
  sponsor: RelaySponsor,
): Promise<PlannedPayout> {
  const tuple = options.tuple ?? (await currentDeployment(service))
  if (tuple.l2Token.toLowerCase() !== token.toString().toLowerCase()) {
    throw new Error("The withdrawal token differs from its source deployment")
  }
  const { quote, domain, latency } = options.release
  if (!tuple.oxideWithdrawer || !tuple.feeJar) {
    throw new WalletError("config.invalid", "The withdrawal deployment has no release contract")
  }
  if (
    !isAddressEqual(getAddress(domain.l1Portal.toString()), getAddress(tuple.portal)) ||
    !domain.l2Token.equals(token)
  ) {
    throw new WalletError("invariant", "the portal domain is for another deployment")
  }
  const operation = burnOperation(burn, options, tuple)
  const measured = options.multiStep
    ? options.multiStep.measured
    : plainPayoutRelease({ chainId: domain.l1ChainId, token: getAddress(tuple.token) })
  return {
    executor: operation.executor,
    userPayload: operation.userPayload,
    release: await planWithdrawalRelease(
      wallet,
      sponsor,
      {
        oxideWithdrawer: getAddress(tuple.oxideWithdrawer),
        domain,
        feeJar: getAddress(tuple.feeJar),
      },
      operation,
      quote,
      { gasLimit: withdrawalGasLimit(measured), latency },
    ),
    memo: operation.recoveryMemo ?? Buffer.alloc(0),
  }
}

/** The checked burn `options` name. */
function burnOperation(
  burn: PlannedBurn,
  { multiStep, executorPayout }: WithdrawalOptions,
  tuple: WithdrawalDeployment,
): WithdrawOperation {
  if (multiStep) {
    assertRouteBurn(burn, multiStep, tuple.feeJar)
    return multiStep.operation
  }
  assertPayoutDeployment(executorPayout, tuple)
  return buildExecutorPayout(executorPayout, { ...burn, proverTip: burn.proverTip ?? 0n })
}

/** The withdrawal a contract's nested `withdraw` makes for `payout`, as its batch declares it. */
export function nestedWithdrawal(
  payout: PlannedPayout,
  burn: { from: AztecAddress; amount: bigint; proverTip: bigint; authwitNonce?: Fr },
): ReleasedWithdrawal {
  return {
    kind: "withdraw",
    from: burn.from,
    executor: payout.executor,
    userPayload: payout.userPayload,
    amount: burn.amount,
    proverTip: burn.proverTip,
    buildFinalizationRequestCall: payout.release.call,
    release: payout.release,
    recoveryMemo: payout.memo,
    authwitNonce: burn.authwitNonce,
  }
}

/** {@link planPayout} as a direct `withdraw` from `from`. */
export async function planWithdrawal(
  wallet: ObsidionWallet,
  service: ContractService,
  token: AztecAddress,
  burn: PlannedBurn & { authwitNonce?: Fr },
  options: WithdrawalOptions,
  sponsor: RelaySponsor,
): Promise<ReleasedWithdrawal> {
  const payout = await planPayout(wallet, service, token, burn, options, sponsor)
  return nestedWithdrawal(payout, { ...burn, proverTip: burn.proverTip ?? 0n })
}

/**
 * Throws unless `route` is this burn's, alone, over a route through its executor's adapters and
 * the deployment's fee jar. The route never names its sender, so a link's escrow burns a route
 * built before its address is known.
 */
function assertRouteBurn(burn: PlannedBurn, route: RouteBurn, feeJar: string | undefined): void {
  const { operation, executor, recipient } = route
  if (
    !operation.executor.equals(burn.recipient) ||
    operation.amount !== burn.amount ||
    operation.proverTip !== (burn.proverTip ?? 0n)
  ) {
    throw new WalletError("invariant", "the multi-step route was built for another burn")
  }
  assertRouteOnExecutor(
    {
      executor: operation.executor.toString() as Address,
      payload: decodeMultiStepPayload(operation.userPayload),
    },
    executor,
    feeJar as Address | undefined,
    recipient,
  )
}

/** Throws unless the payout's route is for the bridge the burn leaves and pays its fee jar. */
function assertPayoutDeployment(
  { deployment }: ExecutorRail,
  { portal, token, feeJar }: WithdrawalDeployment,
): void {
  const same = (a: string, b: string | undefined) =>
    b !== undefined && isAddressEqual(getAddress(a), getAddress(b))
  if (
    !same(deployment.portal, portal) ||
    !same(deployment.token, token) ||
    !same(deployment.feeJar, feeJar)
  ) {
    throw new WalletError("invariant", "the executor payout is for another deployment")
  }
}

async function currentDeployment(service: ContractService): Promise<WithdrawalDeployment> {
  const tuple = await service.oxideTuple()
  if (!tuple) throw new Error("The withdrawal deployment is unavailable")
  return tuple
}
