import type { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"

import { WalletError } from "../../engine/errors"
import { DOMAIN_SEPARATORS } from "./derived-key-domains"

export async function deriveKeyFromSecret(secret: Fr, domain: string): Promise<Uint8Array> {
  const separator = DOMAIN_SEPARATORS[domain]
  if (separator === undefined) {
    throw new WalletError("invariant", `Unknown derived-key domain: ${domain}`)
  }
  const derivedFr = await poseidon2HashWithSeparator([secret], separator)
  const key = new Uint8Array(derivedFr.toBuffer())
  if (key.length !== 32) {
    throw new WalletError(
      "invariant",
      `Derived key for domain "${domain}" must be 32 bytes (got ${key.length})`,
    )
  }
  return key
}
