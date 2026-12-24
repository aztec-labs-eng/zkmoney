import { concat, hexToBytes, keccak256, numberToHex, toHex, type Hex } from "viem"
import { linkKeyFromSecret, type LinkKey } from "@obsidion/sdk"
import { WalletError } from "../engine/errors"
import type { FieldLike } from "../oxide/oxideAccountKeys"

const MAX_INDEX = 0xffffffff

/**
 * The key of the account's link number `index` under `label`, counting from 0. Only the master
 * secret derives it, so a new device finds every link by counting up, and nobody else can replace
 * one.
 */
export function indexedLinkKey(masterSecret: FieldLike, label: string, index: number): LinkKey {
  const secretHex = masterSecret.toString()
  // Any other stringification, such as a bigint's digits, would derive a different key.
  if (!/^0x[0-9a-fA-F]+$/.test(secretHex))
    throw new WalletError("invariant", "the master secret must be 0x-hex")
  if (!Number.isInteger(index) || index < 0 || index > MAX_INDEX)
    throw new WalletError("invariant", `${label}: no link has index ${index}`)
  const secret = keccak256(
    concat([secretHex as Hex, toHex(label), numberToHex(index, { size: 4 })]),
  )
  return linkKeyFromSecret(hexToBytes(secret))
}
