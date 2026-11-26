/** Where the withdraw landing and its flow open, in place of their first step. */
import type { ReadonlyStore } from "@obsidion/front-core/headless"
import type { WithdrawalSpeed } from "../../withdraw/withdrawalSpeed"
import type { WithdrawStage } from "./withdrawGateway"
import type { WithdrawalReceiveAsset } from "../../withdraw/withdrawAssets"
import type { Chosen, WithdrawStep } from "./withdrawQuoteView"
import type { WithdrawDonation, WithdrawSent } from "./withdrawTransition"
import type { WithdrawFlowEntry } from "../../withdrawEntry"

export interface WithdrawStart {
  /** The flow is open with this entry. */
  entry?: WithdrawFlowEntry
  history?: WithdrawStep[]
  /** The network and coin picker over the step. */
  picker?: boolean
  query?: string
  name?: string
  chosen?: Chosen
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
  donation?: WithdrawDonation
}
