// Enums for transaction types

export enum TokenAction {
  SEND = "send",
  SHIELD = "shield",
  UNSHIELD = "unshield",
  REDEEM = "redeem",
  MINT = "mint",
  BURN = "burn",
  EMPTY = "",
}

export enum EmailPaymentAction {
  PAY = "Pay To Email",
  CLAIM = "Claim With Email",
  REFUND = "Refund Email",
}

export enum TransactionStatusEnum {
  PENDING = "pending",
  SUCCESS = "success",
  FAILED = "failed",
}

export enum QueueStatus {
  PENDING = "pending",
  INITIALIZING = "initializing",
  SIGNING = "signing",
  PROVING = "proving",
  SIMULATING = "simulating",
  PROVING_AND_SENDING = "proving and sending",
  CONSTRUCTING = "constructing",
  CHECKING = "checking",
  MINING = "mining",
  SENDING = "sending",
  SUCCESS = "success",
  FAILED = "failed",
}

export enum TransactionProgress {
  PENDING = 0,
  INITIALIZING = 10,
  SIGNING = 15,
  SIMULATING = 20,
  CONSTRUCTING = 30,
  PROVING_AND_SENDING = 40,
  MINING = 80,
  SUCCESS = 100,
  FAILED = 100,
}

export enum OtherActionEnum {
  FAUCET = "faucet",
  CONTRACT_CALL = "contract_call",
}

export enum Visibility {
  PUBLIC = "public",
  PRIVATE = "private",
}
