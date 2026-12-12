/** Money and limit arithmetic of the card client. Pure: the caller passes the time. */
import { WalletError } from "../engine/errors"

export const unitsOf = (cents: bigint, unitsPerCent: bigint): bigint => cents * unitsPerCent
/** Rounds down: a value in cents never overstates the tokens. */
export const centsOf = (units: bigint, unitsPerCent: bigint): bigint => units / unitsPerCent

/** Base units in one cent of a token with `decimals` decimals, where one token is one dollar. */
export function unitsPerCentOf(decimals: number): bigint {
  if (!Number.isInteger(decimals) || decimals < 2) {
    throw new WalletError("invariant", `card: a token with ${decimals} decimals has no whole cent`)
  }
  return 10n ** BigInt(decimals - 2)
}

export interface CapsView {
  perTxnCents: bigint
  perDayCents: bigint
  /** A requested change that has not applied yet. */
  pending: { perTxnCents: bigint; perDayCents: bigint; applyAt: bigint } | undefined
}

interface CapsState {
  perTxnUnits: bigint
  perDayUnits: bigint
  pendingPerTxnUnits: bigint
  pendingPerDayUnits: bigint
  capsApplyAt: bigint
}

/**
 * The caps in force at `now`. A pending change becomes current at its apply time, the same rule
 * that every Vault function applies when it reads the caps.
 */
export function effectiveCaps(s: CapsState, now: bigint, unitsPerCent: bigint): CapsView {
  const hasPending = s.capsApplyAt !== 0n
  const applied = hasPending && now >= s.capsApplyAt
  const perTxn = applied ? s.pendingPerTxnUnits : s.perTxnUnits
  const perDay = applied ? s.pendingPerDayUnits : s.perDayUnits
  return {
    perTxnCents: centsOf(perTxn, unitsPerCent),
    perDayCents: centsOf(perDay, unitsPerCent),
    pending:
      hasPending && !applied
        ? {
            perTxnCents: centsOf(s.pendingPerTxnUnits, unitsPerCent),
            perDayCents: centsOf(s.pendingPerDayUnits, unitsPerCent),
            applyAt: s.capsApplyAt,
          }
        : undefined,
  }
}

/** Splits an independent withdrawal into `exit` amounts that each fit one token transfer. */
export function splitExit(totalUnits: bigint, maxNoteUnits: bigint): bigint[] {
  if (maxNoteUnits <= 0n) {
    throw new WalletError("invariant", "card: the token's transfer cap must be positive")
  }
  const amounts: bigint[] = []
  for (let left = totalUnits; left > 0n; ) {
    const amount = left > maxNoteUnits ? maxNoteUnits : left
    amounts.push(amount)
    left -= amount
  }
  return amounts
}
