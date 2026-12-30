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
import { fetchAcrossFees } from "@obsidion/app-client/withdraw_escrows/across_api.js"
import { quoteAcrossBridge } from "@obsidion/app-client/withdraw_escrows/across_bridge.js"
import { swappedAtFloor } from "@obsidion/app-client/withdraw_escrows/escrow_withdrawal.js"
import {
  adapters,
  decodeMultiStepPayload,
  withdrawalRoute,
  type CompiledRoute,
  type MultiStepPayload,
} from "@obsidion/l1-contracts/multi_step/index.js"
import { ACROSS_INPUT_TOKEN_DECIMALS } from "@obsidion/l1-contracts/across_bridge_on_withdraw.js"
import { MAINNET_USDC, MAINNET_USDT } from "@obsidion/l1-contracts/deposit_tokens.js"
import { AcrossAdapterAbi } from "@obsidion/l1-contracts/artifacts.js"
import { predictRecoveryEscrow } from "@obsidion/l1-contracts/recovery_escrow.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import type { WithdrawOperation } from "@oxide/oxide-client/l2_operations.js"
import { decodeFunctionData, getAddress, isAddressEqual, type Address, type Hex } from "viem"
import { encodeWithdrawalMemo } from "../../services/withdrawal/withdrawalMemo.js"
import {
  acrossBridgeRoute,
  type BridgeOutQuote,
  type BridgeOutToken,
} from "../escrow/acrossBridgeOnWithdraw.js"
import { executorAdapter } from "../holdings/holdingDeployment.js"
import { routeTip, simulateExecutorRoute, type QuoteClient } from "../holdings/moveQuote.js"
import { MOVE_RECOVERY_CHUNKS } from "../holdings/moveRoute.js"
import { PAR_TIP_TOKEN, type EthUsdSource } from "../tip/tipQuote.js"
import type { ExecutorRouteDeployment } from "./executorUnwrap.js"
import { withdrawalRecoveryChunks } from "./plainWithdrawal.js"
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
  /** The release's tip, in DAI. */
  relayerTip: bigint
  /** The protocol fee the fee jar takes, in DAI. */
  fee: bigint
  /** Who may take back the burn with `MultiStepExecutor.recover`, and open the refund's escrow. */
  recovery: { salt: Fr; account: Address }
  /** Who Across refunds instead of the recovery escrow. Public. */
  refundTo?: Address
  /** What the salt derives from; the burn's memo carries it. */
  nonce: Hex
}

export interface ExecutorBridgeOut {
  operation: WithdrawOperation
  payload: MultiStepPayload
  /** Who Across refunds. */
  refundTo: Address
  /** The escrow at `refundTo`; absent when the caller named `refundTo`. */
  refundEscrow?: BridgeRefundEscrow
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
  const refund = bridgeOutRefund(deployment, args)
  const route = compileExecutorBridgeOut(deployment, { ...args, refundTo: refund.refundTo })
  const { operation } = buildMultiStepWithdrawal({
    from: args.from,
    executor: EthAddress.fromString(deployment.executor.address),
    amount: args.amount,
    proverTip: args.proverTip,
    relayerTip: args.relayerTip,
    feePoolCut: { amount: args.fee, beneficiary: EthAddress.fromString(deployment.feeJar) },
    compiledRoute: route,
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
  return { operation, payload: decodeMultiStepPayload(operation.userPayload), ...refund }
}

/**
 * Where Across refunds a bridge-out: the address the caller named, else the escrow its recovery
 * account opens, so the deposit never names that account.
 */
function bridgeOutRefund(
  { executor }: ExecutorRouteDeployment,
  { recovery, refundTo }: Pick<ExecutorBridgeOutArgs, "recovery" | "refundTo">,
): Pick<ExecutorBridgeOut, "refundTo" | "refundEscrow"> {
  if (refundTo) return { refundTo }
  if (!executor.recoveryEscrowFactory) {
    throw new WalletError("invariant", `${executor.id} has no recovery escrow factory`)
  }
  const refundEscrow: BridgeRefundEscrow = {
    factory: getAddress(executor.recoveryEscrowFactory),
    recoveryCommitment: deriveRecoveryCommitment(
      recovery.salt,
      EthAddress.fromString(recovery.account),
    ).toString() as Hex,
  }
  return { refundTo: bridgeRefundEscrowAddress(refundEscrow), refundEscrow }
}

/** The address of `escrow`, computed without RPC. */
export const bridgeRefundEscrowAddress = (escrow: BridgeRefundEscrow): Address =>
  predictRecoveryEscrow(escrow.factory, escrow.recoveryCommitment)

/** Where a simulated route sends what it deposits; only nonzero matters. */
const SIMULATION_ADDRESS: Address = `0x${"0b".repeat(20)}`

/** The release tip the simulation pays: nonzero, so the measured gas counts the tip's transfer. */
const SIMULATION_TIP = 1n

/**
 * Prices a bridge-out of `amount`: the release's tip, by simulating the route on the executor,
 * then Across's fee on what the conversion deposits after the fee and the tip.
 */
export async function quoteExecutorBridgeOut(
  client: QuoteClient,
  eth: EthUsdSource,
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
  const funding = (releaseTip: bigint) => ({
    amount: args.amount,
    withdrawalRelayerTip: 0n,
    proverTip: args.proverTip,
    // As the escrow's tip, so a refusal of too small an amount names the release's tip.
    relayerTip: releaseTip,
    plainWithdrawalExecutor: { address: EthAddress.ZERO, fee: args.fee },
    route: across,
  })
  const api = { baseUrl: args.acrossApiUrl }
  // A tip only shrinks the deposit, so the tip-free fee is one the simulated route can afford.
  const free = funding(0n)
  const tipFreeFees = await fetchAcrossFees(free, api)
  const ceiling = quoteAcrossBridge(free, tipFreeFees)
  const route = compileExecutorBridgeOut(deployment, {
    token: args.token,
    chainId: args.chainId,
    recipient: SIMULATION_ADDRESS,
    acrossFee: ceiling.acrossFee,
    // The floor the burn will carry, so a pool that pays less refuses the quote, not the release.
    conversionMinOut: stableConversionMinOut({
      amount: args.amount,
      proverTip: args.proverTip,
      fee: args.fee,
      relayerTip: SIMULATION_TIP,
    }),
    refundTo: SIMULATION_ADDRESS,
  })
  const tip = await routeTip(client, eth, PAR_TIP_TOKEN, () =>
    simulateExecutorRoute(
      client,
      { executor: deployment.executor.address as Address },
      { portal: deployment.portal, token: deployment.token },
      // The payload holds the fee's transfer to the fee jar ahead of the route's.
      {
        ...route,
        transfers: [{ amount: args.fee, recipient: deployment.feeJar }, ...route.transfers],
      },
      { executed: args.amount - args.proverTip, relayerTip: SIMULATION_TIP },
    ),
  )
  const priced = funding(tip.relayerTip)
  const pricedFees = await fetchAcrossFees(priced, api)
  const { acrossFee, minReceived } = quoteAcrossBridge(priced, pricedFees)
  return { acrossFee, minReceived, tip }
}

/**
 * The least a route's DAI-to-stablecoin conversion must return of `amount` after the fee and the
 * tip, in 6-decimal units: 1% under the peg.
 */
export function stableConversionMinOut(args: {
  amount: bigint
  proverTip: bigint
  fee: bigint
  relayerTip: bigint
}): bigint {
  return swappedAtFloor({
    amount: args.amount,
    withdrawalRelayerTip: 0n,
    proverTip: args.proverTip,
    relayerTip: args.relayerTip,
    plainWithdrawalExecutor: { address: EthAddress.ZERO, fee: args.fee },
  })
}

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
