import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  type FinalizationRequestBroadcastParams,
  finalizationRequestCallFor,
} from "@obsidion/app-client/withdrawal_finalization_request.js"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import {
  BroadcasterContract,
  type ContractService,
  ensureContractRegisteredInPXE,
  getBroadcasterArtifact,
} from "@obsidion/contracts"
import { WalletError } from "@obsidion/core/errors"
import type { MultiStepExecutor } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { getAddress, isAddressEqual, type Address } from "viem"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type { WithdrawOperation } from "../../oxide/withdrawal/walletWithdrawals.js"
import { buildExecutorPayout, type ExecutorRail } from "../../oxide/withdrawal/executorPayout.js"
import { assertRouteOnExecutor } from "../../oxide/holdings/holdingDeployment.js"

export type WithdrawalDeployment = Pick<
  OxideEnvTuple,
  "portal" | "token" | "l2Token" | "l2Broadcaster" | "feeJar"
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
}

/** How a burn settles on the deployment's `MultiStepExecutor`. */
export type WithdrawalOptions = {
  /** The source deployment. Absent: the contract service's current tuple. */
  tuple?: WithdrawalDeployment
} & (
  | { multiStep: RouteBurn; executorPayout?: never }
  /** A burn to its recipient, in the burned token. */
  | { executorPayout: ExecutorRail; multiStep?: never }
)

/** Where a burn settles and what it commits to; the burn itself is a direct withdraw or a nested one. */
export interface PlannedPayout {
  /** The executor the burn pays. */
  executor: EthAddress
  /** The user payload the burn commits to: the route the executor runs and the relayer tip. */
  userPayload: Buffer
  /** Where the burn tx broadcasts the finalization request, so a relayer can release the burn. */
  finalizationRequest: FinalizationRequestBroadcastParams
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
 * Plan a burn of `amount` from `from`, and the finalization request the same tx broadcasts. It settles into the
 * deployment's `MultiStepExecutor`: `multiStep` runs its route, and `executorPayout` pays `recipient`.
 */
export async function planPayout(
  wallet: ObsidionWallet,
  service: ContractService,
  token: AztecAddress,
  burn: PlannedBurn,
  options: WithdrawalOptions,
): Promise<PlannedPayout> {
  const tuple = options.tuple ?? (await currentDeployment(service))
  if (tuple.l2Token.toLowerCase() !== token.toString().toLowerCase()) {
    throw new Error("The withdrawal token differs from its source deployment")
  }
  if (!tuple.l2Broadcaster) throw new Error("The withdrawal deployment has no broadcaster")
  const operation = burnOperation(burn, options, tuple)
  return {
    executor: operation.executor,
    userPayload: operation.userPayload,
    finalizationRequest: await finalizationRequestOf(wallet, service, tuple, tuple.l2Broadcaster),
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
  burn: { from: AztecAddress; amount: bigint; proverTip: bigint },
): WithdrawOperation {
  return {
    kind: "withdraw",
    from: burn.from,
    executor: payout.executor,
    userPayload: payout.userPayload,
    amount: burn.amount,
    proverTip: burn.proverTip,
    buildFinalizationRequestCall: finalizationRequestCallFor(payout.finalizationRequest),
    recoveryMemo: payout.memo,
  }
}

/** {@link planPayout} as a direct `withdraw` from `from`. */
export async function planWithdrawal(
  wallet: ObsidionWallet,
  service: ContractService,
  token: AztecAddress,
  burn: PlannedBurn & { authwitNonce?: Fr },
  options: WithdrawalOptions,
): Promise<WithdrawOperation> {
  const { executor, userPayload, finalizationRequest, memo } = await planPayout(
    wallet,
    service,
    token,
    burn,
    options,
  )
  return {
    kind: "withdraw",
    from: burn.from,
    executor,
    userPayload,
    amount: burn.amount,
    proverTip: burn.proverTip ?? 0n,
    buildFinalizationRequestCall: finalizationRequestCallFor(finalizationRequest),
    recoveryMemo: memo,
    authwitNonce: burn.authwitNonce,
  }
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

/** Where a burn on `tuple` broadcasts its finalization request. */
async function finalizationRequestOf(
  wallet: ObsidionWallet,
  service: ContractService,
  tuple: Pick<WithdrawalDeployment, "portal" | "token">,
  l2Broadcaster: string,
): Promise<FinalizationRequestBroadcastParams> {
  return {
    broadcaster: await registerBroadcaster(wallet, service, l2Broadcaster),
    portal: EthAddress.fromString(tuple.portal),
    payoutToken: EthAddress.fromString(tuple.token),
  }
}

async function currentDeployment(service: ContractService): Promise<WithdrawalDeployment> {
  const tuple = await service.oxideTuple()
  if (!tuple) throw new Error("The withdrawal deployment is unavailable")
  return tuple
}

/** The Broadcaster at `l2Broadcaster`, registered in the PXE, for building its calls. */
export async function registerBroadcaster(
  wallet: ObsidionWallet,
  service: ContractService,
  l2Broadcaster: string,
): Promise<BroadcasterContract> {
  const address = AztecAddress.fromStringUnsafe(l2Broadcaster)
  const artifact = await service.getArtifactForInstance(address, getBroadcasterArtifact)
  await ensureContractRegisteredInPXE(wallet.pxe, wallet.node, address, () =>
    Promise.resolve(artifact),
  )
  return BroadcasterContract.at(address, artifact, wallet)
}
