import { bytesToHex, concat, keccak256, toBytes, type Hex, type PrivateKeyAccount } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { secp256k1 } from "@noble/curves/secp256k1"
import { bytes32, type FieldLike } from "../../../oxide/oxideAccountKeys"
import { WalletError } from "../../../engine/errors"

/**
 * The Base account behind cash-out `index`. Each cash-out takes the next index, so no two share an address, and a
 * wallet restored from its secret re-derives every one of them.
 */
export function deriveCashOutAccount(masterSecret: FieldLike, index: number): PrivateKeyAccount {
  if (!Number.isSafeInteger(index) || index < 0)
    throw new WalletError("invariant", `Bad cash-out index ${index}`)
  const secret = masterSecret.toString()
  if (!/^0x[0-9a-fA-F]+$/.test(secret))
    throw new WalletError("invariant", "The master secret must be 0x-hex")
  const label = bytesToHex(toBytes(`zk.money:peer-cash:${index}`))
  const scalar = BigInt(keccak256(concat([secret as Hex, label]))) % secp256k1.CURVE.n
  return privateKeyToAccount(bytes32(scalar === 0n ? 1n : scalar))
}
