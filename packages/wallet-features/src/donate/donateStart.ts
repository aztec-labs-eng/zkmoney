/** Where a dev mock opens the donate page: a visitor's, or an account's, on a state. */
import type { DonateState } from "../flows/donate/donateTransition"

export interface DonateStart {
  /** The short link's code. */
  code: string
  /** Whole dollars, as a link's `?amount=` names them. */
  amount?: bigint
  state?: Partial<DonateState>
  visitor?: boolean
}
