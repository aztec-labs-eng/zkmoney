export type MovingPart =
  | { kind: "main"; atomic: bigint | undefined }
  | { kind: "savings"; atomic: bigint }
  | { kind: "links"; count: number }

export function selectMoving(
  balance: bigint | undefined,
  savings: { lines: number; total: bigint | undefined },
  funding: bigint,
  refunds: number,
): { total: bigint | undefined; parts: MovingPart[] } {
  const main = balance === undefined ? undefined : balance > funding ? balance - funding : 0n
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
