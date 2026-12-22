export const MOVE_SCAN_SPAN = 10_000n
export const MOVE_SCAN_MARGIN = 64n

export function scanRange(from: bigint, head: bigint): { from: bigint; to: bigint } | undefined {
  const last = from + MOVE_SCAN_SPAN - 1n
  const to = head < last ? head : last
  return from <= to ? { from, to } : undefined
}

export function moveScanRange(
  move: { scanFrom: bigint; scannedTo?: bigint },
  head: bigint,
): { from: bigint; to: bigint } | undefined {
  return scanRange((move.scannedTo ?? move.scanFrom - 1n) + 1n, head)
}

export function scannedTo(scanFrom: bigint, to: bigint, head: bigint): bigint | undefined {
  const edge = head - MOVE_SCAN_MARGIN
  const settled = to < edge ? to : edge
  return settled >= scanFrom ? settled : undefined
}
