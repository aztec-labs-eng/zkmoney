// Transaction Service Constants
import {
  TokenActionEnum,
  TransactionStatusEnum,
  QueueStatusEnum,
  OtherActionEnum,
} from "../../types/enums"

// Progress values
export const TRANSACTION_PROGRESS = {
  COMPLETE: 100,
  INITIAL: 0,
} as const

export const TOKEN_ACTIONS = {
  // Token actions
  SEND: TokenActionEnum.SEND,
  SHIELD: TokenActionEnum.SHIELD,
  UNSHIELD: TokenActionEnum.UNSHIELD,
  REDEEM: TokenActionEnum.REDEEM,
  MINT: TokenActionEnum.MINT,
  BURN: TokenActionEnum.BURN,
} as const

export const TRANSACTION_ACTIONS = {
  FAUCET: OtherActionEnum.FAUCET,
  CONTRACT_CALL: OtherActionEnum.CONTRACT_CALL,
} as const

export const TRANSACTION_STATUS = {
  PENDING: TransactionStatusEnum.PENDING,
  SUCCESS: TransactionStatusEnum.SUCCESS,
  FAILED: TransactionStatusEnum.FAILED,
} as const

// Queue status values - using enums
export const QUEUE_STATUS = {
  PENDING: QueueStatusEnum.PENDING,
  SUCCESS: QueueStatusEnum.SUCCESS,
  FAILED: QueueStatusEnum.FAILED,
} as const

// Log prefixes
export const LOG_PREFIX = "[TransactionService]" as const
