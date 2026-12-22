import { bytesToHex, concat, hexToBytes, keccak256, toBytes, type Hex } from "viem"
import { linkKeyFromSecret, type LinkKey } from "@obsidion/sdk"
import { WalletError } from "../../engine/errors"
import type { FieldLike } from "../../oxide/oxideAccountKeys"

const PAY_DETAILS_KEY_LABEL = "zk.money:pay-details"

export function payDetailsLinkKey(masterSecret: FieldLike): LinkKey {
  const secretHex = masterSecret.toString()
  if (!/^0x[0-9a-fA-F]+$/.test(secretHex))
    throw new WalletError("invariant", "the master secret must be 0x-hex")
  const secret = keccak256(concat([secretHex as Hex, bytesToHex(toBytes(PAY_DETAILS_KEY_LABEL))]))
  return linkKeyFromSecret(hexToBytes(secret))
}
