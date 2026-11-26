import { savingsTotal, type SavingsLine } from "@obsidion/front-core"

/** One part of what the move takes: a balance in base units, or the open paylinks it takes back. */
export type MovingPart =
  | { kind: "main"; atomic: bigint | undefined }
  | { kind: "savings"; atomic: bigint }
  | { kind: "links"; count: number }

/**
 * What B8's move takes to the new account once the backup is confirmed: what Main Account keeps
 * after paying `funding`, Savings, and the `refunds` open paylinks it takes back. The total is
 * undefined until Main Account and every Savings line are read; Main Account is always a part.
 */
export function selectMoving(
  balance: bigint | undefined,
  savings: SavingsLine,
  funding: bigint,
  refunds: number,
): { total: bigint | undefined; parts: MovingPart[] } {
  const main = balance === undefined ? undefined : balance > funding ? balance - funding : 0n
  // An account with no Savings line has nothing there to move.
  const saved = savings.lines.length === 0 ? 0n : savingsTotal(savings)
  return {
    total: main === undefined || saved === undefined ? undefined : main + saved,
    parts: [
      { kind: "main", atomic: main },
      ...(saved !== undefined && saved > 0n ? [{ kind: "savings" as const, atomic: saved }] : []),
      ...(refunds > 0 ? [{ kind: "links" as const, count: refunds }] : []),
    ],
  }
}
