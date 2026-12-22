import type { ReadonlyStore } from "@obsidion/front-core/headless"
import type { WithdrawalSpeed } from "../../withdraw/withdrawalSpeed"
import type { WithdrawStage } from "./withdrawGateway"
import type { WithdrawalReceiveAsset } from "../../withdraw/withdrawAssets"
import type { Chosen, WithdrawStep } from "./withdrawQuoteView"
import type { WithdrawDonation, WithdrawSent } from "./withdrawTransition"
import type { WithdrawFlowEntry } from "../../withdrawEntry"

export interface WithdrawStart {
  entry?: WithdrawFlowEntry
  history?: WithdrawStep[]
  picker?: boolean
  query?: string
  name?: string
  chosen?: Chosen
  chainId?: number
  coin?: WithdrawalReceiveAsset
  amount?: string
  maxed?: boolean
  side?: "from" | "to"
  gasAtomic?: bigint
  speed?: WithdrawalSpeed
  feeChanged?: boolean
  stage?: WithdrawStage
  signing?: ReadonlyStore<boolean>
  sent?: WithdrawSent
  donation?: WithdrawDonation
}
