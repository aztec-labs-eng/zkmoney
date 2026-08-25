/**
 * The group payout composer's rules: typed per-member amounts become the sparse `GroupPayout` the
 * contract takes, checked against the balance and the six-leg fan-out cap. A close is held to a
 * stricter rule than a payout — it must drain the group exactly, because the close nullifier bars
 * every later payout and whatever is left stays in an escrow nothing can spend. Pure so vitest
 * covers it without the asset layer.
 */
import { formatUnits } from "viem"
import type { GroupPayout } from "@obsidion/core/types"
import { parseEscrowAmount } from "@obsidion/front-core"
import { MAX_GROUP_PAYOUT_LEGS } from "@obsidion/sdk"

export { MAX_GROUP_PAYOUT_LEGS }

export type PayoutErrorCode = "invalid" | "empty" | "leg-cap" | "over" | "residual"

export interface ComposedPayout {
  /** Roster slots with a positive amount, ascending — the contract's canonical leg order. */
  recipients: number[]
  amounts: bigint[]
  total: bigint
  /** `balance - total`; negative once the composer spends more than the group holds. */
  remainder: bigint
  /** Why this cannot be signed, or undefined when it can. */
  error?: string
  errorCode?: PayoutErrorCode
}

/** Copy for the cap, shown wherever a proposal would fan out past it. */
export const LEG_CAP_HINT = `One payout pays at most ${MAX_GROUP_PAYOUT_LEGS} members. Pay some out, then close.`

function usd(atomic: bigint, decimals: number): string {
  return `$${formatUnits(atomic < 0n ? -atomic : atomic, decimals)}`
}

/**
 * One typed amount per roster slot into a payout. Blank and "0" rows are not legs; anything
 * unparseable, over the balance, or past the leg cap comes back as an error the composer shows
 * instead of a signable proposal. A close additionally has to assign the whole balance.
 */
export function composeGroupPayout(
  inputs: string[],
  decimals: number,
  balance: bigint,
  opts: { close?: boolean } = {},
): ComposedPayout {
  const recipients: number[] = []
  const amounts: bigint[] = []
  let malformed = false

  inputs.forEach((raw, slot) => {
    const text = raw.trim()
    if (text === "") return
    let atomic: bigint
    try {
      atomic = parseEscrowAmount(text, decimals).atomic
    } catch {
      malformed = true
      return
    }
    if (atomic < 0n) {
      malformed = true
      return
    }
    if (atomic === 0n) return
    recipients.push(slot)
    amounts.push(atomic)
  })

  const total = amounts.reduce((sum, a) => sum + a, 0n)
  const base: ComposedPayout = { recipients, amounts, total, remainder: balance - total }
  const fail = (errorCode: PayoutErrorCode, error: string): ComposedPayout => ({
    ...base,
    error,
    errorCode,
  })

  if (malformed) return fail("invalid", "Enter valid amounts.")
  if (recipients.length === 0) return fail("empty", "Give at least one member an amount.")
  if (recipients.length > MAX_GROUP_PAYOUT_LEGS) return fail("leg-cap", LEG_CAP_HINT)
  if (total > balance) return fail("over", "That's more than the group holds.")
  if (opts.close && base.remainder > 0n) {
    return fail("residual", `${usd(base.remainder, decimals)} still unassigned.`)
  }
  return base
}

/** The signable proposal for a composed payout. */
export function groupPayoutOf(
  composed: Pick<ComposedPayout, "recipients" | "amounts">,
  salt: string,
  close = false,
): GroupPayout {
  return { recipients: composed.recipients, amounts: composed.amounts, salt, close }
}

/**
 * The last check before a signature or a submission: the balance moves whenever another member
 * contributes, so a proposal composed a minute ago may no longer drain the group. Returns the
 * refusal, or undefined when the proposal still holds.
 */
export function validateAgainstBalance(
  payout: GroupPayout,
  balance: bigint,
  decimals: number,
): string | undefined {
  if (payout.recipients.length === 0) return "Give at least one member an amount."
  if (payout.recipients.length > MAX_GROUP_PAYOUT_LEGS) return LEG_CAP_HINT
  const total = payout.amounts.reduce((sum, a) => sum + a, 0n)
  if (total > balance) return "That's more than the group holds."
  if (payout.close && total < balance) {
    return `The group balance changed. ${usd(
      balance - total,
      decimals,
    )} is still unassigned, so this close would strand it.`
  }
  return undefined
}
