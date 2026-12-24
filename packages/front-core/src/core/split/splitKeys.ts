import { bytesToHex, concat, keccak256, numberToHex, toHex } from "viem"
import { BN254_FR_MODULUS } from "@obsidion/core/constants"
import type { LinkKey } from "@obsidion/sdk"
import { WalletError } from "../../engine/errors"
import type { FieldLike } from "../../oxide/oxideAccountKeys"
import { indexedLinkKey } from "../linkKeys"

const SPLIT_KEY_LABEL = "zk.money:split"
const SHARE_LABEL = "zk.money:split-share"

/**
 * The key that signs the account's split number "index", counting from 0. Only the master secret
 * derives it, so a new device finds every split by counting up, and nobody else can replace one.
 */
export function splitLinkKey(masterSecret: FieldLike, index: number): LinkKey {
  return indexedLinkKey(masterSecret, SPLIT_KEY_LABEL, index)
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
