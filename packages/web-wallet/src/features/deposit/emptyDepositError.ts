/**
 * The deposit address holds none of the token a recovery would move. It has its own type so a
 * caller can treat it as "nothing to recover right now" rather than a failure; the message is the
 * Settings recovery's own.
 */
export class EmptyDepositError extends Error {
  constructor() {
    super("This deposit address holds none of that token.")
    this.name = "EmptyDepositError"
  }
}
