/** A withdrawal's recipient before it is paid: its ENS name, its screening, and its use of Ethereum. */
import type { EngineFailure } from "../protocol"

/** Predicate's verdict on an address, by the policy Oxide's relayer enforces. */
export type ScreenVerdict =
  | { status: "compliant" }
  /** `reason`: why the policy blocked the address, when it said. */
  | { status: "blocked"; reason?: { code: string; message: string } }
  /** No verdict came, which blocks as `blocked` does. */
  | { status: "error"; failure: EngineFailure }

/** What Ethereum shows of an address. A fact is absent when its read did not answer. */
export interface AddressActivity {
  /** The address holds code: it is a contract. */
  code?: boolean
  nonce?: number
  /** Its ETH, in wei as decimal text. */
  balanceWei?: string
}

export interface RecipientRequests {
  /**
   * The address an ENS name points to, or null when it points nowhere or the network has no ENS.
   * `invalid` when the text is not a name ENS can read. A lookup that fails is a failure.
   */
  resolveEns: { params: { name: string }; result: { address: string | null; invalid?: true } }
  /**
   * Screens an address on the chain it sends from, the L1 when `chainId` is absent. The page keeps
   * a compliant verdict, a blocked one for a minute, and asks again after an error.
   */
  screenAddress: { params: { address: string; chainId?: number }; result: ScreenVerdict }
  /** Reads an address's code, nonce and ETH on `chainId`, which must be the L1. */
  checkAddress: {
    params: { address: string; chainId: number }
    result: { facts: AddressActivity }
  }
}
