/**
 * A bridge-out on the deployment's `MultiStepExecutor`: the release pays the protocol fee to the
 * deployment's fee jar, converts the rest of the DAI into the bridge's token and deposits it on
 * Across, in one L1 transaction. When no Across relayer fills the deposit, Across refunds its
 * depositor, which it publishes. So the depositor is an escrow that hides the recovery account.
 */
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { WalletError } from "@obsidion/core/errors"
import { buildMultiStepWithdrawal } from "@obsidion/app-client/executors/multi_step_withdrawal.js"
import { ACROSS_FILL_DEADLINE_OFFSET } from "@obsidion/app-client/quotes/providers/across.js"
import { fetchAcrossFees } from "@obsidion/app-client/bridge_out/across_api.js"
import {
  ACROSS_INPUT_TOKEN_DECIMALS,
  convertedAtFloor,
  quoteAcrossBridge,
  type ConversionFunding,
} from "@obsidion/app-client/bridge_out/across_bridge.js"
import {
  adapters,
  decodeMultiStepPayload,
  withdrawalRoute,
  type CompiledRoute,
  type MultiStepPayload,
} from "@obsidion/l1-contracts/multi_step/index.js"
import {
  MAINNET_DAI,
  MAINNET_USDC,
  MAINNET_USDT,
} from "@obsidion/l1-contracts/deposit_tokens.js"
import { AcrossAdapterAbi } from "@obsidion/l1-contracts/artifacts.js"
import type { MeasuredRelease } from "@obsidion/l1-contracts/relay_gas.js"
import { predictRecoveryEscrow } from "@obsidion/l1-contracts/recovery_escrow.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import type { WithdrawOperation } from "@oxide/oxide-client/l2_operations.js"
import { decodeFunctionData, getAddress, isAddressEqual, type Address, type Hex } from "viem"
import { encodeWithdrawalMemo } from "../../services/withdrawal/withdrawalMemo.js"
import { executorAdapter } from "../holdings/holdingDeployment.js"
import { simulateExecutorRoute, type QuoteClient } from "../holdings/moveQuote.js"
import { MOVE_RECOVERY_CHUNKS } from "../holdings/moveRoute.js"
import { acrossBridgeRoute, type BridgeOutQuote, type BridgeOutToken } from "./acrossRoutes.js"
import { withFeeTransfer, type ExecutorRouteDeployment } from "./executorUnwrap.js"
import { measuredRoute } from "./measuredRoute.js"
import { withdrawalRecoveryChunks } from "./walletWithdrawals.js"
import { decodeStableConversion, stableConversion } from "./stableConversion.js"

/** Where a bridge-out lands and what Across keeps of it. */
export interface ExecutorBridgeOutTerms {
  token: BridgeOutToken
  chainId: number
  /** Where Across lands the output on `chainId`. */
  recipient: Address
  /** Across input-token units the deposit leaves Across. */
  acrossFee: bigint
  /** Across input-token units the conversion must return at least. */
  conversionMinOut: bigint
  /** Who receives an Across refund. Public. */
  refundTo: Address
}

/** The `RecoveryEscrow` an Across refund waits in: its factory, and the commitment that derives it. */
export interface BridgeRefundEscrow {
  factory: Address
  recoveryCommitment: Hex
}

export interface ExecutorBridgeOutArgs extends Omit<ExecutorBridgeOutTerms, "refundTo"> {
  from: AztecAddress
  amount: bigint
  proverTip: bigint
  /** What the fee jar takes, in DAI. */
  fee: bigint
  /** Who may take back the burn with `MultiStepExecutor.recover`, and open the refund's escrow. */
  recovery: { salt: Fr; account: Address }
  /** What the salt derives from; the burn's memo carries it. */
  nonce: Hex
}

export interface ExecutorBridgeOut {
  operation: WithdrawOperation
  payload: MultiStepPayload
  /** The escrow Across refunds, at `bridgeRefundEscrowAddress`. */
  refundEscrow: BridgeRefundEscrow
  /** The release the route was measured as: a USDT bridge-out of mainnet DAI alone. */
  measured: MeasuredRelease | undefined
}

/**
 * The burn to the executor that runs a bridge-out. Throws `move.routeTooLong` when its recovery
 * data takes more than a sponsored withdrawal's budget.
 */
export function buildExecutorBridgeOut(
  deployment: ExecutorRouteDeployment,
  args: ExecutorBridgeOutArgs,
): ExecutorBridgeOut {
  if (BigInt(args.recovery.account) === 0n) {
    throw new Error("buildExecutorBridgeOut: the recovery account must be nonzero")
  }
  const refundEscrow = bridgeOutRefund(deployment, args)
  const route = compileExecutorBridgeOut(deployment, {
    ...args,
    refundTo: bridgeRefundEscrowAddress(refundEscrow),
  })
  const { operation } = buildMultiStepWithdrawal({
    from: args.from,
    executor: EthAddress.fromString(deployment.executor.address),
    amount: args.amount,
    proverTip: args.proverTip,
    relayerTip: 0n,
    feePoolCut: { amount: args.fee, beneficiary: EthAddress.fromString(deployment.feeJar) },
    compiledRoute: route,
    recipient: EthAddress.fromString(args.recipient),
    recoveryAccount: EthAddress.fromString(args.recovery.account),
    recoverySalt: args.recovery.salt,
    recoveryMemo: encodeWithdrawalMemo({ executorBridge: { nonce: args.nonce } }),
  })
  const chunks = withdrawalRecoveryChunks(operation)
  if (chunks > MOVE_RECOVERY_CHUNKS) {
    throw new WalletError(
      "move.routeTooLong",
      `the bridge-out's recovery data takes ${chunks} chunks, over ${MOVE_RECOVERY_CHUNKS}`,
    )
  }
  return {
    operation,
    payload: decodeMultiStepPayload(operation.userPayload),
    refundEscrow,
    measured:
      args.token === "USDT" ? measuredRoute(deployment, MAINNET_DAI, "BRIDGE_OUT_USDT") : undefined,
  }
}

/** Where Across refunds a bridge-out: the escrow its recovery account opens, so the deposit never names that account. */
function bridgeOutRefund(
  { executor }: ExecutorRouteDeployment,
  { recovery }: Pick<ExecutorBridgeOutArgs, "recovery">,
): BridgeRefundEscrow {
  if (!executor.recoveryEscrowFactory) {
    throw new WalletError("invariant", `${executor.id} has no recovery escrow factory`)
  }
  return {
    factory: getAddress(executor.recoveryEscrowFactory),
    recoveryCommitment: deriveRecoveryCommitment(
      recovery.salt,
      EthAddress.fromString(recovery.account),
    ).toString() as Hex,
  }
}

/** The address of `escrow`, computed without RPC. */
export const bridgeRefundEscrowAddress = (escrow: BridgeRefundEscrow): Address =>
  predictRecoveryEscrow(escrow.factory, escrow.recoveryCommitment)

/** Where a simulated route sends what it deposits; only nonzero matters. */
const SIMULATION_ADDRESS: Address = `0x${"0b".repeat(20)}`

/**
 * Prices a bridge-out of `amount`: Across's fee on what the conversion deposits after the fee, once
 * the route ran in a simulation on the executor.
 */
export async function quoteExecutorBridgeOut(
  client: QuoteClient,
  deployment: ExecutorRouteDeployment,
  args: {
    token: BridgeOutToken
    chainId: number
    amount: bigint
    proverTip: bigint
    fee: bigint
    acrossApiUrl?: string
  },
): Promise<BridgeOutQuote> {
  const across = acrossBridgeRoute(args.token, args.chainId)
  if (!across) throw new Error(`Across has no ${args.token} route to chain ${args.chainId}`)
  const funding = {
    amount: args.amount,
    proverTip: args.proverTip,
    fee: args.fee,
    relayerTip: 0n,
    route: across,
  }
  const quote = quoteAcrossBridge(
    funding,
    await fetchAcrossFees(funding, { baseUrl: args.acrossApiUrl }),
  )
  const route = compileExecutorBridgeOut(deployment, {
    token: args.token,
    chainId: args.chainId,
    recipient: SIMULATION_ADDRESS,
    acrossFee: quote.acrossFee,
    // The floor the burn will carry, so a pool that pays less refuses the quote, not the release.
    conversionMinOut: stableConversionMinOut(funding),
    refundTo: SIMULATION_ADDRESS,
  })
  await simulateExecutorRoute(
    client,
    { executor: deployment.executor.address as Address },
    { portal: deployment.portal, token: deployment.token },
    withFeeTransfer(deployment, args.fee, route),
    { executed: args.amount - args.proverTip, relayerTip: 0n },
  )
  return quote
}

/**
 * The least a route's DAI-to-stablecoin conversion must return of `amount` after the prover tip
 * and the fee, in 6-decimal units: 1% under the peg.
 */
export const stableConversionMinOut = (funding: Omit<ConversionFunding, "relayerTip">): bigint =>
  convertedAtFloor({ ...funding, relayerTip: 0n })

/** What an executor bridge-out's payload names, read back on a device that did not make it. */
export interface ExecutorBridgeOutRoute {
  token: BridgeOutToken
  chainId: number
  recipient: Address
  acrossFee: bigint
  /** Output-token units the recipient receives at the conversion's floor. */
  minReceived: bigint
  /** Who Across refunds. */
  refundTo: Address
  /** The escrow at `refundTo`; absent when the factory does not derive that address. */
  refundEscrow?: BridgeRefundEscrow
  /** The protocol fee the route's transfer pays. */
  fee: bigint
}

/**
 * The bridge-out a payload runs: one fee transfer to `feeJar`, a conversion, then an Across
 * deposit of a route Across has. Anything else reads as no bridge-out. `recoveryEscrowFactory`
 * derives the escrow a refund waits in.
 */
export function decodeExecutorBridgeOut(
  payload: MultiStepPayload,
  feeJar: Address | undefined,
  recoveryEscrowFactory?: Address,
): ExecutorBridgeOutRoute | undefined {
  const [convert, deposit] = payload.steps
  const [transfer, ...extra] = payload.transfers
  if (!convert || !deposit || payload.steps.length !== 2 || !transfer || extra.length > 0) {
    return undefined
  }
  if (!feeJar || !isAddressEqual(getAddress(transfer.recipient), feeJar)) return undefined
  const conversionMinOut = decodeStableConversion(convert.data)?.minOut
  const across = decodeAcrossDeposit(deposit.data)
  if (conversionMinOut === undefined || !across) return undefined
  const token = (["USDC", "USDT"] as const).find((candidate) =>
    isAddressEqual(
      (candidate === "USDC" ? MAINNET_USDC : MAINNET_USDT).toString() as Address,
      across.inputToken,
    ),
  )
  const chainId = Number(across.destinationChainId)
  const route = token && acrossBridgeRoute(token, chainId)
  if (
    !route ||
    !isAddressEqual(route.acrossOutputToken.toString() as Address, across.outputToken)
  ) {
    return undefined
  }
  if (conversionMinOut <= across.fee) return undefined
  const scale = 10n ** BigInt(route.acrossOutputTokenDecimals - ACROSS_INPUT_TOKEN_DECIMALS)
  const refundTo = getAddress(across.depositor)
  const refundEscrow = recoveryEscrowFactory && {
    factory: recoveryEscrowFactory,
    recoveryCommitment: payload.recoveryCommitment,
  }
  return {
    token,
    chainId,
    recipient: getAddress(across.recipient),
    acrossFee: across.fee,
    minReceived: (conversionMinOut - across.fee) * scale,
    refundTo,
    ...(refundEscrow && isAddressEqual(bridgeRefundEscrowAddress(refundEscrow), refundTo)
      ? { refundEscrow }
      : {}),
    fee: transfer.amount,
  }
}

function decodeAcrossDeposit(data: Hex) {
  try {
    const call = decodeFunctionData({ abi: AcrossAdapterAbi, data })
    return call.functionName === "acrossDeposit" ? call.args[0] : undefined
  } catch {
    return undefined
  }
}

/** The route the remainder runs: the conversion, then the Across deposit. */
function compileExecutorBridgeOut(
  deployment: ExecutorRouteDeployment,
  terms: ExecutorBridgeOutTerms,
): CompiledRoute {
  const across = acrossBridgeRoute(terms.token, terms.chainId)
  if (!across) throw new Error(`Across has no ${terms.token} route to chain ${terms.chainId}`)
  const { executor, token: dai } = deployment
  const { across: acrossAdapter } = adapters({
    chainId: 1n,
    configs: { across: { address: executorAdapter(executor, "across") } },
  })
  const token = across.acrossInputToken.toString() as Address
  const convert = stableConversion(deployment, terms.token, terms.conversionMinOut)
  const deposit = acrossAdapter.deposit({
    inputToken: token,
    destinationChainId: across.destinationChainId,
    outputToken: across.acrossOutputToken.toString() as Address,
    outputDecimals: across.acrossOutputTokenDecimals,
    recipient: terms.recipient,
    fee: terms.acrossFee,
    refundTo: terms.refundTo,
    fillDeadlineOffset: ACROSS_FILL_DEADLINE_OFFSET,
  })
  return withdrawalRoute({ token: dai }).remainder((lane) => lane.step(convert).end(deposit))
}
