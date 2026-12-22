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
  type Step,
} from "@obsidion/l1-contracts/multi_step/index.js"
import { ACROSS_INPUT_TOKEN_DECIMALS } from "@obsidion/l1-contracts/across_bridge_on_withdraw.js"
import { MAINNET_USDC, MAINNET_USDT } from "@obsidion/l1-contracts/deposit_tokens.js"
import {
  AcrossAdapterAbi,
  CurveAdapterAbi,
  MakerPsmAdapterAbi,
} from "@obsidion/l1-contracts/artifacts.js"
import type { WithdrawOperation } from "@oxide/oxide-client/l2_operations.js"
import { decodeFunctionData, getAddress, isAddressEqual, type Address, type Hex } from "viem"
import { encodeWithdrawalMemo } from "../../services/withdrawal/withdrawalMemo.js"
import {
  acrossBridgeRoute,
  type BridgeOutQuote,
  type BridgeOutToken,
} from "../escrow/acrossBridgeOnWithdraw.js"
import { PSM_MAINNET } from "../holdings/conversions/psm.js"
import { executorAdapter } from "../holdings/holdingDeployment.js"
import { routeTip, simulateExecutorRoute, type QuoteClient } from "../holdings/moveQuote.js"
import { MOVE_RECOVERY_CHUNKS } from "../holdings/moveRoute.js"
import { PAR_TIP_TOKEN, type EthUsdSource } from "../tip/tipQuote.js"
import type { ExecutorRouteDeployment } from "./executorUnwrap.js"
import { withdrawalRecoveryChunks } from "./plainWithdrawal.js"

export interface ExecutorBridgeOutTerms {
  token: BridgeOutToken
  chainId: number
  recipient: Address
  acrossFee: bigint
  conversionMinOut: bigint
  refundTo: Address
}

export interface ExecutorBridgeOutArgs extends Omit<ExecutorBridgeOutTerms, "refundTo"> {
  from: AztecAddress
  amount: bigint
  proverTip: bigint
  relayerTip: bigint
  fee: bigint
  recovery: { salt: Fr; account: Address }
  nonce: Hex
}

export interface ExecutorBridgeOut {
  operation: WithdrawOperation
  payload: MultiStepPayload
}

export function buildExecutorBridgeOut(
  deployment: ExecutorRouteDeployment,
  args: ExecutorBridgeOutArgs,
): ExecutorBridgeOut {
  if (BigInt(args.recovery.account) === 0n) {
    throw new Error("buildExecutorBridgeOut: the recovery account must be nonzero")
  }
  const route = compileExecutorBridgeOut(deployment, { ...args, refundTo: args.recovery.account })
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
  return { operation, payload: decodeMultiStepPayload(operation.userPayload) }
}

const SIMULATION_ADDRESS: Address = `0x${"0b".repeat(20)}`

const SIMULATION_TIP = 1n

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
    relayerTip: releaseTip,
    plainWithdrawalExecutor: { address: EthAddress.ZERO, fee: args.fee },
    route: across,
  })
  const api = { baseUrl: args.acrossApiUrl }
  const free = funding(0n)
  const tipFreeFees = await fetchAcrossFees(free, api)
  const ceiling = quoteAcrossBridge(free, tipFreeFees)
  const route = compileExecutorBridgeOut(deployment, {
    token: args.token,
    chainId: args.chainId,
    recipient: SIMULATION_ADDRESS,
    acrossFee: ceiling.acrossFee,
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

export interface ExecutorBridgeOutRoute {
  token: BridgeOutToken
  chainId: number
  recipient: Address
  acrossFee: bigint
  minReceived: bigint
  refundTo: Address
  fee: bigint
}

export function decodeExecutorBridgeOut(
  payload: MultiStepPayload,
  feeJar: Address | undefined,
): ExecutorBridgeOutRoute | undefined {
  const [convert, deposit] = payload.steps
  const [transfer, ...extra] = payload.transfers
  if (!convert || !deposit || payload.steps.length !== 2 || !transfer || extra.length > 0) {
    return undefined
  }
  if (!feeJar || !isAddressEqual(getAddress(transfer.recipient), feeJar)) return undefined
  const conversionMinOut = decodeConversionMinOut(convert.data)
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
  return {
    token,
    chainId,
    recipient: getAddress(across.recipient),
    acrossFee: across.fee,
    minReceived: (conversionMinOut - across.fee) * scale,
    refundTo: getAddress(across.depositor),
    fee: transfer.amount,
  }
}

function decodeConversionMinOut(data: Hex): bigint | undefined {
  try {
    const call = decodeFunctionData({ abi: [...MakerPsmAdapterAbi, ...CurveAdapterAbi], data })
    if (call.functionName === "psmBuyGem") return call.args[2]
    if (call.functionName === "curveExchange") return call.args[4]
  } catch {
  }
  return undefined
}

function decodeAcrossDeposit(data: Hex) {
  try {
    const call = decodeFunctionData({ abi: AcrossAdapterAbi, data })
    return call.functionName === "acrossDeposit" ? call.args[0] : undefined
  } catch {
    return undefined
  }
}

const THREE_POOL_MAINNET: Address = "0xbEbc44782C7dB0a1A60Cb6fe97d0b483032FF1C7"

function compileExecutorBridgeOut(
  deployment: ExecutorRouteDeployment,
  terms: ExecutorBridgeOutTerms,
): CompiledRoute {
  const across = acrossBridgeRoute(terms.token, terms.chainId)
  if (!across) throw new Error(`Across has no ${terms.token} route to chain ${terms.chainId}`)
  const { executor, token: dai } = deployment
  const { makerPsm, curve, across: acrossAdapter } = adapters({
    chainId: 1n,
    configs: {
      makerPsm: { address: executorAdapter(executor, "makerPsm") },
      curve: { address: executorAdapter(executor, "curve") },
      across: { address: executorAdapter(executor, "across") },
    },
  })
  const token = across.acrossInputToken.toString() as Address
  const convert: Step =
    terms.token === "USDC"
      ? makerPsm.buyGem({
          psm: { address: getAddress(PSM_MAINNET.litePsm), stable: dai, gem: token },
          minOut: terms.conversionMinOut,
        })
      : curve.exchange({
          pool: {
            address: THREE_POOL_MAINNET,
            coins: [dai, MAINNET_USDC.toString() as Address, MAINNET_USDT.toString() as Address],
          },
          from: dai,
          to: token,
          minOut: terms.conversionMinOut,
        })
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
