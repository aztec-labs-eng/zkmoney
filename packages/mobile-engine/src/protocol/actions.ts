/** Whether the account may start each action now: front-core's action verdict. */

export type EngineAction =
  | "send"
  | "receive"
  | "deposit"
  | "withdraw"
  | "link"
  | "requests"
  | "savings"
  | "claim"

/**
 * `open`, or why the action waits:
 * - `name`: the account needs a name first.
 * - `home`: the name's claim is still landing.
 * - `upgrade`: the account must upgrade first; `holding` while that is not known.
 * - `moving`: a backup passkey rotation moves the balance.
 * - `checking`: whether the sponsored rail carries the account is not known yet.
 * - `registering`: the account's registration has yet to reach the rollup.
 * - `refund`: withdraw refunds an old version's funds to L1.
 * - `backup`: a backup passkey add has yet to switch the account.
 */
export type EngineVerdict =
  | "open"
  | "name"
  | "home"
  | "upgrade"
  | "holding"
  | "moving"
  | "checking"
  | "registering"
  | "refund"
  | "backup"

export type EngineActions = Record<EngineAction, EngineVerdict>
