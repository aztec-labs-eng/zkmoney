/** One part of what the move takes: a balance in base units, or the open paylinks it takes back. */
export type MovingPart =
  | { kind: "main"; atomic: bigint | undefined }
  | { kind: "savings"; atomic: bigint }
  | { kind: "links"; count: number }

/**
 * What B8's move takes to the new account once the backup is confirmed: what Main Account keeps
 * after paying `funding`, Savings, and the `refunds` open paylinks it takes back. `savings` is the
 * account's Savings lines and their total, undefined while a line with shares is unpriced. The
 * total is undefined until Main Account and every Savings line are read; Main Account is always a
 * part.
 */
export function selectMoving(
  balance: bigint | undefined,
  savings: { lines: number; total: bigint | undefined },
  funding: bigint,
  refunds: number,
): { total: bigint | undefined; parts: MovingPart[] } {
  const main = balance === undefined ? undefined : balance > funding ? balance - funding : 0n
  // An account with no Savings line has nothing there to move.
  const saved = savings.lines === 0 ? 0n : savings.total
  return {
    total: main === undefined || saved === undefined ? undefined : main + saved,
    parts: [
      { kind: "main", atomic: main },
      ...(saved !== undefined && saved > 0n ? [{ kind: "savings" as const, atomic: saved }] : []),
      ...(refunds > 0 ? [{ kind: "links" as const, count: refunds }] : []),
    ],
  }
}
