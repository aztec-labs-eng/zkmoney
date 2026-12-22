export interface K1PointArg {
  x: bigint
  y: bigint
}

export interface UserRecord {
  l2Address: `0x${string}`
  rollupVersion: bigint
  publicKey: K1PointArg
  resolverOperator: `0x${string}`
}

export interface RegistrationIntent {
  owner: `0x${string}`
  nameHash: `0x${string}`
  record: UserRecord
  fee: bigint
  recipientCommitment: `0x${string}`
  namePortalRecipient: `0x${string}`
}

export type RegistrationKind = "standard" | "earned_tag"

export interface RegistrationSchedule {
  min: bigint
  fee: bigint
}

export interface RegistrationPricing extends RegistrationSchedule {
  kind: RegistrationKind
  ask: bigint
}

export interface SignedTermsResponse {
  fee: string
  minDeposit: string
  nonce: string
  deadline: string
  signature: `0x${string}`
  reduced: boolean
  ticket: boolean
}

export interface NameHold {
  deadline: string
}

export interface NameClaimResponse {
  signature: `0x${string}`
  nonce: string
  deadline: string
  hold: NameHold
  terms?: SignedTermsResponse
}

export interface DrawnNameResponse {
  tag: string
  nameHash: `0x${string}`
  grantToken: string
  expiresAt: number
}

export interface NameReservationResponse {
  nameHashes: `0x${string}`[]
  issued: { nameHash: `0x${string}`; hold: NameHold }[]
}
