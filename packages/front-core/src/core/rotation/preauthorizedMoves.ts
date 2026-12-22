import type { SpendShape } from "@obsidion/sdk"
import { planMove, spentShape, unreadDeposits, withNotes } from "./planMove"

export const INTENTS_PER_SIGNATURE = 4

export interface PreauthHolding {
  token: string
  shape: SpendShape
  cap: bigint
}

export interface PreauthLink {
  link: string
  token: string
  amount: bigint
}

export type PlannedSend = { link: string } | { token: string; amount: bigint }

export function preauthorizedTransfers(input: {
  pay: { token: string; amount: bigint }
  holdings: readonly PreauthHolding[]
  refunds: readonly Pick<PreauthLink, "token" | "amount">[]
}): { token: string; amount: bigint }[] {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  return input.holdings.flatMap(({ token, shape, cap }) => {
    const paid = same(token, input.pay.token) ? spentShape(shape, input.pay.amount) : shape
    const refunds = input.refunds.filter((l) => same(l.token, token)).map((l) => l.amount)
    const left = withNotes(paid, refunds)
    if (left.balance === 0n) return []
    return planMove(left, cap, unreadDeposits(left)).chunks.map(({ amount }) => ({ token, amount }))
  })
}

export function planPreauthorizedMoves(input: {
  pay: { token: string; amount: bigint }
  holdings: readonly PreauthHolding[]
  links: readonly PreauthLink[]
}): PlannedSend[] {
  const transfers = preauthorizedTransfers({ ...input, refunds: input.links })
  return [...input.links.map(({ link }) => ({ link })), ...transfers]
}

export function signatureOf(index: number): number {
  const first = INTENTS_PER_SIGNATURE - 1
  return index < first ? 0 : 1 + Math.floor((index - first) / INTENTS_PER_SIGNATURE)
}

export function payApprovals(sends: number): number {
  return signatureOf(sends - 1) + 1
}
