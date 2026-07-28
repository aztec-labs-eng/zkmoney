import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { computeRecipientHash as oxideComputeRecipientHash } from "@oxide/oxide-lib/content_hash.js"
import type { Hex } from "viem"

function frFromBigInt(value: bigint): Fr {
  if (value < 0n) throw new Error(`non-negative required, got ${value}`)
  return new Fr(value % Fr.MODULUS)
}

function aztecAddressFrom(value: AztecAddress | `0x${string}`): AztecAddress {
  return typeof value === "string" ? AztecAddress.fromStringUnsafe(value) : value
}

export function computeStealthRecipientHash(
  sharedSecret: bigint,
  recipient: AztecAddress | `0x${string}`,
): Hex {
  return oxideComputeRecipientHash(frFromBigInt(sharedSecret), aztecAddressFrom(recipient)).toString() as Hex
}
