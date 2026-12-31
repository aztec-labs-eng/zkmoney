import {
  bytesToHex,
  concat,
  hexToBytes,
  isAddress,
  keccak256,
  numberToHex,
  toHex,
  type Hex,
} from "viem"
import { BN254_FR_MODULUS } from "@obsidion/core/constants"
import { linkKeyFromSecret, type LinkKey } from "@obsidion/sdk"
import { WalletError } from "../../engine/errors"
import type { FieldLike } from "../../oxide/oxideAccountKeys"

const SPLIT_KEY_LABEL = "zk.money:split"
const SHARE_LABEL = "zk.money:split-share"
const MAX_SPLIT_INDEX = 0xffffffff

/**
 * The rollups, by L1 address, whose split keys leave the rollup out: Aztec v6 on mainnet
 * (2070860440) and on Sepolia (679261766). Splits are published there under those keys, so adding
 * or removing one strands them.
 */
const ROLLUPS_LEFT_OUT: readonly string[] = [
  "0xe37a2663cc9c119ba41572c40fab0bbb23a5402f",
  "0x1f435a7f2da358caf887a470faeee7d5d5f4efba",
]

/**
 * The key that signs the account's split number "index" on the rollup whose L1 address is
 * "networkId", counting from 0. Only the master secret derives it, so a new device finds every split
 * by counting up, and nobody else can replace one. The count starts over on each rollup, so the
 * address keeps a split from repeating one made on another.
 */
export function splitLinkKey(masterSecret: FieldLike, networkId: string, index: number): LinkKey {
  const secretHex = masterSecret.toString()
  // Any other stringification, such as a bigint's digits, would derive a different key.
  if (!/^0x[0-9a-fA-F]+$/.test(secretHex))
    throw new WalletError("invariant", "the master secret must be 0x-hex")
  if (!Number.isInteger(index) || index < 0 || index > MAX_SPLIT_INDEX)
    throw new WalletError("invariant", "no split has index " + index)
  if (!isAddress(networkId, { strict: false }))
    throw new WalletError("invariant", `the rollup "${networkId}" is not an address`)
  const rollup = ROLLUPS_LEFT_OUT.includes(networkId.toLowerCase()) ? [] : [networkId]
  const secret = keccak256(
    concat([secretHex as Hex, toHex(SPLIT_KEY_LABEL), ...rollup, numberToHex(index, { size: 4 })]),
  )
  return linkKeyFromSecret(hexToBytes(secret))
}

/**
 * The request id share "share" of the split under "seed" goes by: a field, as a paying send's
 * "Transfer.meta" carries it. Anyone holding the link derives it, so a payer who picks their name
 * pays that share and the requester's devices read which share it was.
 */
export function splitShareRequestId(seed: Uint8Array, share: number): string {
  if (!Number.isInteger(share) || share < 0 || share > 0xff)
    throw new WalletError("invariant", "no share has index " + share)
  const hash = keccak256(
    concat([toHex(SHARE_LABEL), bytesToHex(seed), numberToHex(share, { size: 1 })]),
  )
  return numberToHex(BigInt(hash) % BN254_FR_MODULUS, { size: 32 })
}
