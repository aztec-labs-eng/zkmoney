import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { readPlainWithdrawalFee } from "@obsidion/app-client/executors/plain_withdrawal_executor.js"
import {
  buildStablecoinWithdrawal,
  readStablecoinWithdrawalExecutor,
} from "@obsidion/app-client/executors/stablecoin_withdrawal_executor.js"
import {
  type FinalizationRequestBroadcastParams,
  finalizationRequestCallFor,
} from "@obsidion/app-client/withdrawal_finalization_request.js"
import { encodePlainWithdrawalPayload } from "@obsidion/l1-contracts/plain_withdrawal_executor.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import {
  StablecoinWithdrawalRoute,
  encodeStablecoinWithdrawalPayload,
} from "@obsidion/l1-contracts/stablecoin_withdrawal_executor.js"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import { MAINNET_USDC, MAINNET_USDT } from "@obsidion/l1-contracts/deposit_tokens.js"
import {
  BroadcasterContract,
  type ContractService,
  ensureContractRegisteredInPXE,
  getBroadcasterArtifact,
} from "@obsidion/contracts"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { MultiStepExecutor } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { getAddress, isAddressEqual, type Address, type Hex, type PublicClient } from "viem"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type {
  PlainWithdrawalContext,
  WithdrawOperation,
} from "../../oxide/withdrawal/plainWithdrawal.js"
import type { SwapRecovery } from "../../oxide/escrow/swapOnWithdraw.js"
import {
  buildExecutorPayout,
  type ExecutorPayoutRail,
} from "../../oxide/withdrawal/executorPayout.js"
import { assertRouteOnExecutor } from "../../oxide/holdings/holdingDeployment.js"
import { encodeWithdrawalMemo } from "./withdrawalMemo.js"

export type WithdrawalDeployment = Pick<
  OxideEnvTuple,
  | "portal"
  | "token"
  | "l2Token"
  | "plainWithdrawalExecutor"
  | "stablecoinWithdrawalExecutor"
  | "stablecoinWithdrawalSubsidy"
  | "l2Broadcaster"
  | "feeJar"
>

export interface WithdrawalOptions {
  /** The source deployment. Absent: the contract service's current tuple. */
  tuple?: WithdrawalDeployment
  /** Reads the executor's fee. */
  l1: Pick<PublicClient, "readContract">
  /**
   * A vault move `buildMove` built, a bridge-out `buildExecutorBridgeOut` built, an unwrap
   * `buildExecutorUnwrap` built, an ETH swap `buildExecutorSwap` built, or a swapped payout
   * `buildSwappedExecutorPayout` built: the burn pays `operation`'s executor, the deployment's
   * `MultiStepExecutor`, which the burn's recipient names, under a route through `executor`'s
   * adapters and to the deployment's fee jar. Its memo names which of them the route is. A
   * payout's route may also pay `recipient` straight from the executor.
   */
  multiStep?: {
    operation: WithdrawOperation
    executor: MultiStepExecutor
    recipient?: Address
  }
  /** A burn to its recipient, in the burned token, through the deployment's `MultiStepExecutor`. */
  executorPayout?: ExecutorPayoutRail
  /**
   * A burn to its recipient through the deployment's stablecoin withdrawal executor, whose subsidy relays the
   * finalization request. Without it or `executorPayout`, a burn to its recipient pays the plain executor.
   */
  stablecoin?: StablecoinPayout
}

/**
 * What a stablecoin payout pays the recipient: DAI as is, or what the executor swaps at release, which is USDC or USDT
 * and optionally a gas share of ETH.
 */
export type StablecoinPayout = { route: "DAI" } | SwappedStablecoinPayout

/** A payout with a swap at release. A swap can fail, so the wallet holds the payout's recovery. */
export interface SwappedStablecoinPayout {
  route: "DAI" | "USDC" | "USDT"
  /** The least the recipient gets, in the output token's decimals; 0 on the DAI route. Less reverts the release,
   *  which then waits for `recover`. */
  minOut: bigint
  /** DAI the executor swaps to ETH for the recipient before its route. A pool off the price feed skips it, and the DAI
   *  stays in the route. */
  daiForGas?: bigint
  /** The account that may sign `recover`, and the salt its commitment hides it under. */
  recovery: SwapRecovery
  /** What the salt derives from. The burn's memo carries it, so a rebuilt record can still recover. */
  nonce: Hex
}

export const isSwappedPayout = (payout: StablecoinPayout): payout is SwappedStablecoinPayout =>
  "recovery" in payout

const OUTPUT_TOKENS = { USDC: MAINNET_USDC, USDT: MAINNET_USDT } as const

/** Where a burn settles and what it commits to; the burn itself is a direct withdraw or a nested one. */
export interface PlannedPayout {
  /** The executor the burn pays. */
  executor: EthAddress
  /** The executor whose payload the batch checks, and its fee. */
  plainWithdrawal: PlainWithdrawalContext
  /** The user payload the burn commits to: the recipient it pays and the relayer tip. */
  userPayload: Buffer
  /** Where the burn tx broadcasts the finalization request, so a relayer can release the burn. */
  finalizationRequest: FinalizationRequestBroadcastParams
  /** The burn's recovery memo, so a rescan rebuilds its record. */
  memo: Buffer
}

export interface PlannedWithdrawal extends Pick<PlannedPayout, "plainWithdrawal"> {
  operation: WithdrawOperation
}

/** The user payload a wallet burn to `recipient` commits to; it offers `WITHDRAW_RELAYER_TIP`. */
export function plainUserPayload(recipient: EthAddress): Buffer {
  return encodePlainWithdrawalPayload({ recipient, relayerTip: WITHDRAW_RELAYER_TIP })
}

/**
 * A DAI payout with no gas share never fails, so nobody needs its `recover`: its recovery commits to `recipient` under
 * a zero salt, which shows nothing the payload does not.
 */
const DAI_RECOVERY_SALT = Fr.ZERO

/**
 * The user payload a burn to `recipient` through the stablecoin withdrawal executor commits to, DAI when no `payout`
 * names a swap; it offers `WITHDRAW_RELAYER_TIP`. An email link's proof binds it before the burn is planned.
 */
export function stablecoinUserPayload(
  recipient: EthAddress,
  payout: StablecoinPayout = { route: "DAI" },
): Buffer {
  const swapped = isSwappedPayout(payout)
  const recovery = swapped
    ? deriveRecoveryCommitment(payout.recovery.salt, EthAddress.fromString(payout.recovery.account))
    : deriveRecoveryCommitment(DAI_RECOVERY_SALT, recipient)
  return encodeStablecoinWithdrawalPayload({
    route: StablecoinWithdrawalRoute[payout.route],
    recipient,
    daiForGas: swapped ? payout.daiForGas ?? 0n : 0n,
    minOut: swapped ? payout.minOut : 0n,
    recoveryCommitment: recovery.toString() as Hex,
    relayerTip: WITHDRAW_RELAYER_TIP,
  })
}

/** What a burn moves: `proverTip` defaults to zero. */
export interface PlannedBurn {
  from: AztecAddress
  recipient: EthAddress
  amount: bigint
  proverTip?: bigint
}

/**
 * Plan a burn of `amount` from `from` to `recipient`, and the finalization request the same tx broadcasts. A
 * stablecoin payout settles into the deployment's stablecoin withdrawal executor, whose subsidy the request targets.
 * A vault move, or an executor bridge-out, unwrap, ETH swap or swapped payout, pays the `MultiStepExecutor`
 * `recipient` names, and an executor payout pays the same executor, whose route pays `recipient`. Any other burn
 * settles into the plain withdrawal executor.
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
  const named = [options.multiStep, options.executorPayout, options.stablecoin].filter(Boolean)
  if (named.length > 1) {
    throw new WalletError("invariant", "a burn settles one way")
  }
  if (options.stablecoin) {
    return planStablecoinPayout(wallet, service, tuple, burn, options, options.stablecoin)
  }
  if (!tuple.plainWithdrawalExecutor || !tuple.l2Broadcaster) {
    throw new Error("The withdrawal deployment has no plain withdrawal executor or broadcaster")
  }
  if (options.multiStep) assertMultiStepBurn(burn, options.multiStep, tuple.feeJar)
  const executor = EthAddress.fromString(tuple.plainWithdrawalExecutor)
  const dai = EthAddress.fromString(tuple.token)
  const [broadcaster, fee] = await Promise.all([
    registerBroadcaster(wallet, service, tuple.l2Broadcaster),
    readPlainWithdrawalFee(options.l1, executor),
  ])

  const portal = EthAddress.fromString(tuple.portal)
  const finalizationRequest = { broadcaster, portal, payoutToken: dai }
  const plainWithdrawal = { executor, fee }

  if (options.multiStep) {
    const { operation } = options.multiStep
    return {
      executor: operation.executor,
      plainWithdrawal,
      userPayload: operation.userPayload,
      finalizationRequest,
      memo: operation.recoveryMemo ?? Buffer.alloc(0),
    }
  }

  if (options.executorPayout) {
    assertPayoutDeployment(options.executorPayout, tuple)
    const operation = buildExecutorPayout(options.executorPayout, {
      from: burn.from,
      recipient: burn.recipient,
      amount: burn.amount,
      proverTip: burn.proverTip ?? 0n,
    })
    return {
      executor: operation.executor,
      plainWithdrawal,
      userPayload: operation.userPayload,
      finalizationRequest,
      memo: Buffer.alloc(0),
    }
  }

  return {
    executor,
    plainWithdrawal,
    userPayload: plainUserPayload(burn.recipient),
    finalizationRequest,
    memo: Buffer.alloc(0),
  }
}

/** A burn to its recipient through the deployment's stablecoin withdrawal executor. */
async function planStablecoinPayout(
  wallet: ObsidionWallet,
  service: ContractService,
  tuple: WithdrawalDeployment,
  burn: PlannedBurn,
  options: WithdrawalOptions,
  payout: StablecoinPayout,
): Promise<PlannedPayout> {
  const { stablecoinWithdrawalExecutor, stablecoinWithdrawalSubsidy, l2Broadcaster } = tuple
  if (!stablecoinWithdrawalExecutor || !stablecoinWithdrawalSubsidy || !l2Broadcaster) {
    throw new Error(
      "The withdrawal deployment has no stablecoin withdrawal executor, subsidy or broadcaster",
    )
  }
  const [broadcaster, executor] = await Promise.all([
    registerBroadcaster(wallet, service, l2Broadcaster),
    readStablecoinWithdrawalExecutor(
      options.l1,
      EthAddress.fromString(stablecoinWithdrawalExecutor),
      EthAddress.fromString(stablecoinWithdrawalSubsidy),
    ),
  ])
  // The request targets the executor's subsidy, as buildStablecoinWithdrawal's own request does.
  const finalizationRequest = {
    broadcaster,
    portal: EthAddress.fromString(tuple.portal),
    target: executor.subsidy,
    payoutToken: EthAddress.fromString(tuple.token),
  }
  const swapped = isSwappedPayout(payout)
    ? {
        ...(payout.route === "DAI" ? {} : { outputToken: OUTPUT_TOKENS[payout.route] }),
        minOut: payout.minOut,
        daiForGas: payout.daiForGas ?? 0n,
        recoveryAccount: EthAddress.fromString(payout.recovery.account),
        recoverySalt: payout.recovery.salt,
        recoveryMemo: encodeWithdrawalMemo({ stablecoin: { nonce: payout.nonce } }),
      }
    : { recoveryAccount: burn.recipient, recoverySalt: DAI_RECOVERY_SALT }
  const { operation } = buildStablecoinWithdrawal({
    from: burn.from,
    executor,
    recipient: burn.recipient,
    relayerTip: WITHDRAW_RELAYER_TIP,
    amount: burn.amount,
    proverTip: burn.proverTip ?? 0n,
    ...swapped,
    finalizationRequestBroadcastParams: finalizationRequest,
  })
  return {
    executor: executor.address,
    plainWithdrawal: { executor: executor.address, fee: executor.fee },
    userPayload: operation.userPayload,
    finalizationRequest,
    memo: operation.recoveryMemo ?? Buffer.alloc(0),
  }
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
): Promise<PlannedWithdrawal> {
  const { executor, plainWithdrawal, userPayload, finalizationRequest, memo } = await planPayout(
    wallet,
    service,
    token,
    burn,
    options,
  )
  return {
    operation: {
      kind: "withdraw",
      from: burn.from,
      executor,
      userPayload,
      amount: burn.amount,
      proverTip: burn.proverTip ?? 0n,
      buildFinalizationRequestCall: finalizationRequestCallFor(finalizationRequest),
      recoveryMemo: memo,
      authwitNonce: burn.authwitNonce,
    },
    plainWithdrawal,
  }
}

/**
 * Throws unless `route` is this burn's, alone, over a route through its executor's adapters and
 * the deployment's fee jar. The route never names its sender, so a link's escrow burns a route
 * built before its address is known.
 */
function assertMultiStepBurn(
  burn: PlannedBurn,
  route: NonNullable<WithdrawalOptions["multiStep"]>,
  feeJar: string | undefined,
): void {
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
  { deployment }: ExecutorPayoutRail,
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
