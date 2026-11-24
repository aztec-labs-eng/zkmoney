/** Where the withdraw landing and its flow open, in place of their first step. */
import type { Address } from "viem"
import type { ReadonlyStore } from "@obsidion/front-core"
import type { WithdrawalSpeed } from "@obsidion/wallet-features/withdraw/withdrawalSpeed"
import type { WithdrawStage } from "@obsidion/wallet-features/engine/withdraw/withdrawGateway"
import type { WithdrawalReceiveAsset } from "@obsidion/wallet-features/withdraw/withdrawAssets"
import type { WithdrawStep } from "../withdrawQuoteView"
import type { WithdrawSent } from "./withdrawTransition"

/** Where the withdraw flow opens. */
export interface WithdrawFlowEntry {
  recipient?: Address
  name?: string
  /** The recipient is the saved ether.fi Cash contact. */
  etherfi?: boolean
  /** A bridge chain to start on, with its first token. */
  startChainId?: number
  /** Opens on the amount, `recipient` already chosen. */
  atAmount?: boolean
  /** With `atAmount`, the network and coin picker opens over the amount first. */
  pick?: boolean
  /** Opens on the ether.fi Cash address in place of the address step. */
  start?: "etherfi"
}

export interface WithdrawStart {
  /** The flow is open with this entry. */
  entry?: WithdrawFlowEntry
  history?: WithdrawStep[]
  /** The network and coin picker over the step. */
  picker?: boolean
  query?: string
  name?: string
  chosen?: { recipient: Address; name?: string }
  chainId?: number
  coin?: WithdrawalReceiveAsset
  amount?: string
  maxed?: boolean
  /** The field `amount` was typed in; From when unset. */
  side?: "from" | "to"
  gasAtomic?: bigint
  speed?: WithdrawalSpeed
  /** The review's fee changed since it was entered. */
  feeChanged?: boolean
  stage?: WithdrawStage
  /** Whether the passkey prompt is up, in place of a live burn's hand-off. */
  signing?: ReadonlyStore<boolean>
  /** Its record, when it has one, is `withdrawals`'. */
  sent?: WithdrawSent
}
