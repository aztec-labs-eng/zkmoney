import type { FundNote } from "../flows/deposit/fundFromWalletTransition"
import type { CarriedAmount } from "../flows/deposit/depositScreenTransition"
import type { LimitsTopic } from "../limits/aboutLimitsView"
import type { SavedL1Wallet } from "@obsidion/front-core/headless"
import type { SentDeposit } from "./sentDepositRecord"

export type DepositFlowStep = "pick" | "intro" | "method" | "privacy"

export type WalletKind = "fund" | "bridge"

export type DepositIntent = "wallet" | "address" | "bridge"

export type DepositStage =
  | "resolving"
  | "broadcasting"
  | "connecting"
  | "minting"
  | "sending"
  | "awaiting-browser"
  | "confirming"
  | "done"

export interface FundStart {
  phase: "form" | "ready" | "switching" | "depositing"
  stage?: DepositStage
  note?: FundNote
  feeChanged?: boolean
}

export interface BridgeInStart {
  step: "amount" | "progress" | "status"
  sending?: boolean
  sent?: string
}

export interface DepositStart {
  entry?: { intent?: DepositIntent; saved?: SavedL1Wallet }
  steps?: DepositFlowStep[]
  origin?: { chainId: number; symbol: string }
  address?: "creating" | "capped" | "ready" | "waiting" | "read-error" | "spotted"
  funded?: bigint
  aboutLimits?: LimitsTopic
  amount?: CarriedAmount
  fund?: FundStart
  sent?: SentDeposit
  bridge?: BridgeInStart
  switching?: boolean
}
