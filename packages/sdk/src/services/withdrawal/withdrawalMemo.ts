/**
 * The memo a burn on the `MultiStepExecutor` carries in its recovery data (oxide's `WithdrawOperation.recoveryMemo`),
 * encrypted to the owner. The burn's payload names its route, so the memo carries only which kind of route it is and
 * the nonce its secrets derive from: a vault move's claim and recovery secrets, and the recovery salt of a bridge-out,
 * an ETH swap, an unwrap to ETH or a swapped payout. A fresh device then rebuilds the record, and its recovery, from
 * chain alone. A plain payout carries an empty memo.
 *
 *   byte 0      format version (0x01)
 *   then        [type: u8][len: u8][value: len bytes] entries: 0x10 vault move nonce, 0x12 bridge-out nonce,
 *               0x13 ETH swap nonce, 0x14 unwrap nonce, 0x15 payout nonce, 32 bytes each. A new kind takes a
 *               type above 0x15: past burns carry the ones below.
 *
 * Decoding is total: any input yields a (possibly empty) memo, never a throw. The nonce is what the wallet asserted at
 * burn time; `withdrawEventSource.ts` reads the rest off the route the burn ran, and `moveBurns.ts` checks a vault
 * move's against its route, before a reader trusts it.
 */

import type { Hex } from "viem"

const VERSION = 0x01
const NONCE_LEN = 32

/** Each kind of route's entry type. */
export const WITHDRAWAL_MEMO_TAGS = {
  vaultMove: 0x10,
  executorBridge: 0x12,
  executorSwap: 0x13,
  executorUnwrap: 0x14,
  executorPayout: 0x15,
} as const

type BurnKind = keyof typeof WITHDRAWAL_MEMO_TAGS

/** Who carries a bridge-out to its chain. */
export type BridgeOutProviderId = "across"

/** What a burn's memo names: the kind of its route, and the nonce its secrets derive from. */
export type BurnMemo = { [K in BurnKind]: Record<K, { nonce: Hex }> }[BurnKind]

/** A decoded memo: at most one of the kinds {@link BurnMemo} names. */
export type WithdrawalMemo = { [K in BurnKind]?: { nonce: Hex } }

const KINDS = Object.entries(WITHDRAWAL_MEMO_TAGS) as [BurnKind, number][]

export function encodeWithdrawalMemo(memo: BurnMemo): Buffer {
  const entries = Object.entries(memo) as [BurnKind, { nonce: Hex }][]
  return Buffer.concat([
    Buffer.from([VERSION]),
    ...entries.map(([kind, { nonce }]) =>
      Buffer.concat([
        Buffer.from([WITHDRAWAL_MEMO_TAGS[kind], NONCE_LEN]),
        nonceBytes(nonce, `${kind} nonce`),
      ]),
    ),
  ])
}

/**
 * A wrong version, a truncated entry, a duplicate (the first wins) or a malformed value never throws. A nonce decodes
 * only as 32 bytes with no other kind's entry beside it, well formed or not.
 */
export function decodeWithdrawalMemo(memo: Buffer): WithdrawalMemo {
  if (memo[0] !== VERSION) return {}
  const values = new Map<number, Buffer>()
  for (let pos = 1; pos + 2 <= memo.length; ) {
    const type = memo[pos]!
    const end = pos + 2 + memo[pos + 1]!
    if (end > memo.length) break
    if (!values.has(type)) values.set(type, memo.subarray(pos + 2, end))
    pos = end
  }
  const [named, ...others] = KINDS.filter(([, type]) => values.has(type))
  const nonce = named && values.get(named[1])
  if (!nonce || others.length > 0 || nonce.length !== NONCE_LEN) return {}
  return { [named[0]]: { nonce: `0x${nonce.toString("hex")}` as Hex } }
}

function nonceBytes(hex: string, what: string): Buffer {
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error(`withdrawal memo ${what} must be ${NONCE_LEN}-byte 0x-hex: ${hex}`)
  }
  return Buffer.from(hex.slice(2), "hex")
}
