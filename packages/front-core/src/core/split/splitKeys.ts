import { bytesToHex, concat, hexToBytes, keccak256, numberToHex, toHex, type Hex } from "viem"
import { BN254_FR_MODULUS } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { linkKeyFromSecret, type LinkKey } from "@obsidion/sdk"
import type { FieldLike } from "../../oxide/oxideAccountKeys"

const SPLIT_KEY_LABEL = "zk.money:split"
const MAX_SPLIT_INDEX = 0xffffffff

/**
 * The key that signs the account's split number `index`, counting from 0. Only the master secret
 * derives it, so a new device finds every split by counting up, and nobody else can replace one.
 */
export function splitLinkKey(masterSecret: FieldLike, index: number): LinkKey {
  const secretHex = masterSecret.toString()
  // Any other stringification, such as a bigint's digits, would derive a different key.
  if (!/^0x[0-9a-fA-F]+$/.test(secretHex))
    throw new WalletError("unknown", "the master secret must be 0x-hex")
  if (!Number.isInteger(index) || index < 0 || index > MAX_SPLIT_INDEX)
    throw new WalletError("unknown", `no split has index ${index}`)
  const secret = keccak256(
    concat([secretHex as Hex, toHex(SPLIT_KEY_LABEL), numberToHex(index, { size: 4 })]),
  )
  return linkKeyFromSecret(hexToBytes(secret))
}

/**
 * The id of the request share `share` of a split goes by: a field, as a paying send's
 * `Transfer.meta` carries it. It comes from the split's secret key, so every device of the
 * requester names the same request and nobody else can.
 */
export function splitShareRequestId(key: LinkKey, share: number): string {
  if (!Number.isInteger(share) || share < 0 || share > 0xff)
    throw new WalletError("unknown", `no share has index ${share}`)
  const hash = keccak256(
    concat([
      toHex("zk.money:split-share"),
      bytesToHex(key.secretKey),
      numberToHex(share, { size: 1 }),
    ]),
  )
  return numberToHex(BigInt(hash) % BN254_FR_MODULUS, { size: 32 })
}
