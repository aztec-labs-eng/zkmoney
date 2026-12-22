export type FrozenRefundKind = "note" | "escrow-note" | "frozen-deposit" | "unprocessed-deposit"

export interface FrozenDepositDescriptor {
  messageKey: string
  messageLeafIndex: string
  l1BlockNumber: string
  sharedSecretSalt: string
  amount: string
}

export interface MigrationDirectDeposit {
  executor?: `0x${string}`
  subsidy: `0x${string}`
  day: number
  nonce: number
  recipientCommitment: `0x${string}`
}

export interface MigrationSavedOperation {
  target: `0x${string}`
  payoutToken: `0x${string}`
  calldata: `0x${string}`
  condition: { kind: number; token: `0x${string}`; recipient: `0x${string}` }
}

export interface MigrationFundingBatch {
  binding: string
  recipient: string
  amount: string
  exitFee: string
  depositFee?: string
  fromBlock: string
  createdAt?: number
  sentAt?: number
  broadcastTx?: string
  received?: boolean
  approved?: boolean
  refunded?: boolean
  announcementTx?: string
  announcements?: number
  announced?: boolean
  abandoned?: boolean
  sourceSelection?: string[]
  sourceKind?: FrozenRefundKind
  resends?: number
  resentAt?: number
  operation?: MigrationSavedOperation
  direct?: MigrationDirectDeposit
}

export type FrozenMigrationFundingBatch = MigrationFundingBatch & { direct: MigrationDirectDeposit }
