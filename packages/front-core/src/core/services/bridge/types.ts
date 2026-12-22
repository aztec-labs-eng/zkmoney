import type { WithdrawalGroupLeg, WithdrawalPhase } from "@obsidion/core/types"
import type {
  BridgeOutProviderId,
  QueueStatus,
  SwapEscrowLayout,
  SwapEscrowOutput,
} from "@obsidion/sdk"
import type { Address, Hash, Hex } from "viem"
import type { Failure } from "../../../engine/errors"

export type WithdrawalCancelReason = "before-signing"

export type { WithdrawalGroupLeg, WithdrawalPhase }

export type WithdrawalProvenance = "deposit-attested" | "saved-recipient" | "donation-link"

export interface WithdrawalDeployment {
  portal: Hex
  l2Token: string
  executor?: Hex
}

export const WITHDRAWAL_RECORD_VERSION = 2

export interface WithdrawalRecord {
  localId: string

  operationId?: string

  detailedStatus?: QueueStatus

  cancelReason?: WithdrawalCancelReason

  version?: number

  l2TxHash?: Hash

  expiresAtMs?: number

  blockNumber?: number

  blockHash?: string

  networkId?: string

  reorgEpoch?: number

  revivedFrom?: number

  revivedAt?: number

  droppedBurn?: boolean

  burnDroppedAt?: number

  recipient: Address

  swapOutput?: SwapEscrowOutput

  swapEscrow?: Address

  swapNonce?: Hex

  swapRecoveryCommitment?: Hex

  swapEscrowFactory?: Address

  swapRelayerTip?: string

  swapEscrowLayout?: SwapEscrowLayout

  swapDaiForGas?: string

  swapMinEthForGas?: string

  skyMove?: {
    direction: "in" | "out"
    factory: Address
    recipientCommitment: Hex
    recoveryCommitment: Hex
    relayerTip: string
    nonce: Hex
    depositScanFrom?: string
    value?: string
  }

  stablecoinPayout?: {
    output: "DAI" | "USDC" | "USDT"
    minOut: string
    daiForGas?: string
    nonce: Hex
    estimatedOut?: string
    estimatedGasOut?: string
    gasDelivered?: string
  }

  executorSwap?: {
    executor: Address
    nonce: Hex
    minOut: string
    wethAdapter: Address
  }
  executorUnwrap?: {
    executor: Address
    nonce: Hex
  }

  vaultMove?: {
    holdingId: string
    nonce: Hex
  }

  bridgeOut?: BridgeOutRecord

  swapExecuteTxHash?: Hex

  recoveryTxHash?: Hex

  recoveryTarget?: Address

  proverTip?: string

  swapEstimatedOut?: string

  swapOutputDecimals?: number

  swapEstimatedGasOut?: string

  recipientAlias?: string

  source?: "paylink"

  intent?: "registration" | "migration" | "backup"

  arrivalFee?: string

  groupId?: Hex

  groupLeg?: WithdrawalGroupLeg

  rebuilt?: boolean
  startTimeEstimated?: boolean

  recipientProvenance: WithdrawalProvenance

  paylinkId?: string

  finalizationRequest?: Hex

  amount: string

  rawAmount?: string

  returned?: string

  relayerTip?: string

  withdrawalFee?: string

  tokenSymbol: string
  tokenDecimals: number

  withdrawalId?: Hex

  l1TxHash?: Hex

  releasedIn?: { blockNumber: string; logIndex: number }

  receivedAmount?: string

  finalizeTxHash?: Hex

  deployment?: WithdrawalDeployment

  phase: WithdrawalPhase

  failure?: Failure

  startTime: number

  endTime?: number

  phaseEnteredAt?: number

  unspentAt?: number

  minedAt?: number

  walletProvider?: string
}

export type BridgeOutRecord = BridgeOutDeposit & (BridgeOutOnEscrow | BridgeOutOnExecutor)

interface BridgeOutDeposit {
  provider: BridgeOutProviderId
  chainId: number
  chainName: string
  minReceived: string
  acrossFee: string
  nonce: Hex
  relayerTip: string
  fillTxHash?: Hex
  filledAmount?: string
}

interface BridgeOutOnEscrow {
  recoveryCommitment: Hex
  executor?: never
  refundTo?: never
}

interface BridgeOutOnExecutor {
  executor: Address
  refundTo: Address
  recoveryCommitment?: never
}

export const WITHDRAWAL_TERMINAL_PHASES: ReadonlySet<WithdrawalPhase> = new Set<WithdrawalPhase>([
  "done",
  "recovered",
  "failed",
])
