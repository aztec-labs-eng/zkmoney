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
import type { Address, Hex, PublicClient } from "viem"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type {
  PlainWithdrawalContext,
  WithdrawOperation,
} from "../../oxide/withdrawal/plainWithdrawal.js"
import type { SwapRecovery } from "../../oxide/escrow/swapOnWithdraw.js"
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
  tuple?: WithdrawalDeployment
  l1: Pick<PublicClient, "readContract">
  multiStep?: { operation: WithdrawOperation; executor: MultiStepExecutor }
  stablecoin?: StablecoinPayout
}

export type StablecoinPayout = { route: "DAI" } | SwappedStablecoinPayout

export interface SwappedStablecoinPayout {
  route: "DAI" | "USDC" | "USDT"
  minOut: bigint
  daiForGas?: bigint
  recovery: SwapRecovery
  nonce: Hex
}

export const isSwappedPayout = (payout: StablecoinPayout): payout is SwappedStablecoinPayout =>
  "recovery" in payout

const OUTPUT_TOKENS = { USDC: MAINNET_USDC, USDT: MAINNET_USDT } as const

export interface PlannedPayout {
  executor: EthAddress
  plainWithdrawal: PlainWithdrawalContext
  userPayload: Buffer
  finalizationRequest: FinalizationRequestBroadcastParams
  memo: Buffer
}

export interface PlannedWithdrawal extends Pick<PlannedPayout, "plainWithdrawal"> {
  operation: WithdrawOperation
}

export function plainUserPayload(recipient: EthAddress): Buffer {
  return encodePlainWithdrawalPayload({ recipient, relayerTip: WITHDRAW_RELAYER_TIP })
}

const DAI_RECOVERY_SALT = Fr.ZERO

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

export interface PlannedBurn {
  from: AztecAddress
  recipient: EthAddress
  amount: bigint
  proverTip?: bigint
}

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

  return {
    executor,
    plainWithdrawal,
    userPayload: plainUserPayload(burn.recipient),
    finalizationRequest,
    memo: Buffer.alloc(0),
  }
}

async function planStablecoinPayout(
  wallet: ObsidionWallet,
  service: ContractService,
  tuple: WithdrawalDeployment,
  burn: PlannedBurn,
  options: WithdrawalOptions,
  payout: StablecoinPayout,
): Promise<PlannedPayout> {
  if (options.multiStep) {
    throw new WalletError("invariant", "a stablecoin payout pays its recipient, not an executor")
  }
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

function assertMultiStepBurn(
  burn: PlannedBurn,
  route: NonNullable<WithdrawalOptions["multiStep"]>,
  feeJar: string | undefined,
): void {
  const { operation, executor } = route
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
  )
}

async function currentDeployment(service: ContractService): Promise<WithdrawalDeployment> {
  const tuple = await service.oxideTuple()
  if (!tuple) throw new Error("The withdrawal deployment is unavailable")
  return tuple
}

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
