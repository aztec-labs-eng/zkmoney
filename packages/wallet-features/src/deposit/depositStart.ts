/** Where the deposit screen and its sheets open, in place of their first step. */
import type { FundNote } from "../flows/deposit/fundFromWalletTransition"
import type { CarriedAmount } from "../flows/deposit/depositScreenTransition"
import type { LimitsTopic } from "../limits/aboutLimitsView"
import type { SavedL1Wallet } from "@obsidion/front-core/headless"
import type { SentDeposit } from "./sentDepositRecord"

/** The deposit modal's steps. */
export type DepositFlowStep = "pick" | "intro" | "method" | "privacy"

export type WalletKind = "fund" | "bridge"

/** Whose address the screen hands out: Main's, or the Verified account's. */
export type DepositRail = "main" | "verified"

/** What the landing entry asked for: after the pick, the wallet, the address or the method. */
export type DepositIntent = "wallet" | "address" | "bridge"

/** Progress stages for a wallet-driven deposit. */
export type DepositStage =
  | "resolving"
  | "broadcasting"
  | "connecting"
  | "minting"
  | "sending"
  | "awaiting-browser"
  | "confirming"
  | "done"

/** Where the send-from-wallet sheet opens. */
export interface FundStart {
  phase: "form" | "ready" | "switching" | "depositing"
  stage?: DepositStage
  /** Why the last send stopped before any transfer. */
  note?: FundNote
  /** The review's fee changed since it was entered. */
  feeChanged?: boolean
}

/** Where the bridge-in sheet opens. */
export interface BridgeInStart {
  step: "amount" | "progress" | "status"
  /** The wallet is asked to approve the bridge call. */
  sending?: boolean
  /** The bridge-in the status step shows: its `bridgeIns` record. */
  sent?: string
}

export interface DepositStart {
  /** The rail the screen deposits on; Main's unless set. A verified screen opens on its address. */
  rail?: DepositRail
  /** The deposit modal is open for `intent`, from a saved wallet when set. */
  entry?: { intent?: DepositIntent; saved?: SavedL1Wallet }
  /** The modal's steps, the last one showing. */
  steps?: DepositFlowStep[]
  /** The network and coin the modal starts on. */
  origin?: { chainId: number; symbol: string }
  /** The address sheet is open at this phase; `creating` and `capped` hold the address back. */
  address?: "creating" | "capped" | "ready" | "waiting" | "read-error" | "spotted"
  /** What the address sheet spotted, base units of the coin. */
  funded?: bigint
  aboutLimits?: LimitsTopic
  amount?: CarriedAmount
  fund?: FundStart
  /** The sent deposit whose status shows; its record is `sipaDeposits`'. */
  sent?: SentDeposit
  bridge?: BridgeInStart
  /** The saved wallet the modal opened from is not the connected account. */
  switching?: boolean
}
