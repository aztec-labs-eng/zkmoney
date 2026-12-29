import { concat, hexToBytes, isAddress, keccak256, numberToHex, toHex, type Hex } from "viem"
import { linkKeyFromSecret, type LinkKey } from "@obsidion/sdk"
import { WalletError } from "../engine/errors"
import type { FieldLike } from "../oxide/oxideAccountKeys"

const MAX_INDEX = 0xffffffff

/**
 * The key of the account's link number `index` under `label`, counting from 0. Only the master
 * secret derives it, so a new device finds every link by counting up, and nobody else can replace
 * one. The count starts over on each rollup, so `networkId`, the rollup's L1 address, keeps a link
 * from repeating one made on another.
 */
export function indexedLinkKey(
  masterSecret: FieldLike,
  label: string,
  index: number,
  networkId?: string,
): LinkKey {
  const secretHex = masterSecret.toString()
  // Any other stringification, such as a bigint's digits, would derive a different key.
  if (!/^0x[0-9a-fA-F]+$/.test(secretHex))
    throw new WalletError("invariant", "the master secret must be 0x-hex")
  if (!Number.isInteger(index) || index < 0 || index > MAX_INDEX)
    throw new WalletError("invariant", `${label}: no link has index ${index}`)
  if (networkId !== undefined && !isAddress(networkId, { strict: false }))
    throw new WalletError("invariant", `${label}: the rollup "${networkId}" is not an address`)
  const secret = keccak256(
    concat([
      secretHex as Hex,
      toHex(label),
      ...(networkId ? [networkId] : []),
      numberToHex(index, { size: 4 }),
    ]),
  )
  return linkKeyFromSecret(hexToBytes(secret))
}
