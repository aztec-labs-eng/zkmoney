import type { Hex } from "viem"

export type PendingRegistrationPhase =
  | "awaiting_deposit"
  | "funded"
  | "confirmed"
  | "failed_taken"
  | "failed_terminal"
  | "replaced"

export type RegistrationUiState = "none" | "pending" | "escalated" | "failed"

export interface PendingRegistrationR1Key {
  qx: Hex
  qy: Hex
}

export interface PendingRegistrationBackup {
  pubkey: PendingRegistrationR1Key
  credentialId: Hex
  envelope: Hex
  pointer?: Hex
  nonDiscoverable?: true
}

export interface PendingRegistrationRecord {
  account: string
  tag: string
  nameHash: Hex
  l2Address: Hex
  r1Key?: PendingRegistrationR1Key
  credentialId?: string
  nonDiscoverable?: true
  backup?: PendingRegistrationBackup
  l1ChainId: number

  sipaAddress: string
  fee: string
  beneficiary?: Hex
  depositToken: Hex
  broadcast: boolean
  fundedAt?: number
  firstFundedAt?: number
  fundingTxHash?: Hex
  sweptAt?: number
  sweepTxHash?: Hex
  submittedFunding?: SubmittedTx
  submittedSweep?: SubmittedTx
  refundedEntry?: { sipaAddress: string; recoveryTxHash: Hex; amount: string }
  replaced?: { sipaAddress: string; refunded: boolean; broadcastSpent: boolean }

  phase: PendingRegistrationPhase
  retries: number
  startTime: number
  endTime?: number
  terms?: RegistrationTerms
  tagConfirmed?: true
  route?: RegistrationRoute
  refunds?: RegistrationRefunds
  notice?: { recovery?: true; acknowledged?: true }
  lapsedAt?: number
  retiredAt?: number
}

export interface SubmittedTx {
  txHash: Hex
  at: number
  from?: Hex
  nonce?: number
}

export const ESCALATION_MAX_RETRIES = 3
export const ESCALATION_MAX_AGE_MS = 48 * 60 * 60 * 1000

const TERMINAL_PHASES: ReadonlySet<PendingRegistrationPhase> = new Set([
  "confirmed",
  "failed_taken",
  "failed_terminal",
  "replaced",
])

export function isTerminalRegistrationPhase(phase: PendingRegistrationPhase): boolean {
  return TERMINAL_PHASES.has(phase)
}

export function isRegistrationEscalated(
  record: Pick<PendingRegistrationRecord, "retries" | "startTime">,
  nowMs: number,
): boolean {
  return (
    record.retries >= ESCALATION_MAX_RETRIES || nowMs - record.startTime > ESCALATION_MAX_AGE_MS
  )
}

export function registrationUiState(
  record: PendingRegistrationRecord | null,
  nowMs: number,
): RegistrationUiState {
  if (!record) return "none"
  if (record.phase === "confirmed" || record.phase === "replaced") return "none"
  if (record.phase === "failed_taken" || record.phase === "failed_terminal") return "failed"
  if (isRegistrationEscalated(record, nowMs)) return "escalated"
  return "pending"
}

export const REGISTRATION_ROUTES = ["random", "paid", "invite", "past_user", "ticket"] as const

export type RegistrationRoute = (typeof REGISTRATION_ROUTES)[number]

export const routeConfirmsTag = (route: RegistrationRoute | undefined): boolean =>
  route !== undefined && route !== "random" && route !== "paid"

export interface RegistrationTerms {
  deadline: number
  fee?: string
  minDeposit?: string
  feeWaived?: boolean
  paylinkFunded?: boolean
  paylinkDeposit?: boolean
  paylinkPastUser?: boolean
  paylinkAmount?: string
  paylinkSender?: string
  paylinkId?: string
  paylinkBlocked?: boolean
  proverTip?: string
  speed?: "standard" | "faster"
  withdrawalFee?: string
  earnedExpected?: boolean
}

export const isTicketSignup = (terms: RegistrationTerms | undefined): boolean =>
  terms?.paylinkFunded === true && !!terms.paylinkId

export interface RegistrationRefunds {
  txHashes: Hex[]
  amounts?: Record<string, string>
}

export const registrationId = (sipaAddress: string) => sipaAddress.toLowerCase()
