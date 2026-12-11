/** The co-signature the Card System's Authorizer gives a fast withdrawal. */
import { SchnorrSignature } from "@aztec-labs/foundation/crypto/schnorr"
import { Fr } from "@aztec-labs/foundation/curves/bn254"

/** The signature as the API sends it: two 32-byte values in hex with no prefix. */
export type CosignatureBody = { s: string; e: string }

/** The four fields the Vault's `withdraw_cosigned` takes as `cosig`. */
export function cosignatureLimbs(signature: CosignatureBody): [Fr, Fr, Fr, Fr] {
  if (!/^[0-9a-f]{64}$/i.test(signature.s) || !/^[0-9a-f]{64}$/i.test(signature.e)) {
    throw new Error("The co-signature is not two 32-byte hex values")
  }
  const bytes = Buffer.concat([Buffer.from(signature.s, "hex"), Buffer.from(signature.e, "hex")])
  return new SchnorrSignature(bytes).toLimbFields() as [Fr, Fr, Fr, Fr]
}
