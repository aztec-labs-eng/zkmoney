// Enums for transaction types

export enum TokenActionEnum {
  SEND = "send",
  SHIELD = "shield",
  UNSHIELD = "unshield",
  REDEEM = "redeem",
  MINT = "mint",
  BURN = "burn",
  EMPTY = "",
}

export enum TransactionStatusEnum {
  PENDING = "pending",
  SUCCESS = "success",
  FAILED = "failed",
}

export enum DetailedTransactionStatusEnum {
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

export enum QueueStatusEnum {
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

export enum OtherActionEnum {
  FAUCET = "faucet",
  CONTRACT_CALL = "contract_call",
}
