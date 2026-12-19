import type { GrumpkinScalar } from "@aztec-labs/foundation/curves/grumpkin"
import {
  computeContractAddressFromInstance,
  computePartialAddress,
  SerializableContractInstancePreimage,
  type ContractInstancePreimageWithAddress,
} from "@aztec-labs/stdlib/contract"
import {
  derivePublicKeyFromSecretKey,
  hashPublicKey,
  type PublicKey,
} from "@aztec-labs/stdlib/keys"

export interface CardPrivacyPackageKeys {
  masterNullifierHidingSecretKey: GrumpkinScalar
  masterIncomingViewingSecretKey: GrumpkinScalar
  masterOutgoingViewingSecretKey: GrumpkinScalar
  masterTaggingSecretKey: GrumpkinScalar
  masterMessageSigningPublicKey: PublicKey
  masterFallbackPublicKey: PublicKey
}

/** Produces plaintext for the approved instance. The caller must encrypt it and clear the returned buffer. */
export async function encodeCardPrivacyPackage(
  keys: CardPrivacyPackageKeys,
  approved: ContractInstancePreimageWithAddress,
): Promise<Buffer> {
  const result = Buffer.alloc(674)
  try {
    const scalars = [
      keys.masterNullifierHidingSecretKey,
      keys.masterIncomingViewingSecretKey,
      keys.masterOutgoingViewingSecretKey,
      keys.masterTaggingSecretKey,
    ] as const
    if (scalars.some((key) => key.isZero())) throw new Error()
    const [nullifier, incoming, outgoing, tagging] = await Promise.all([
      derivePublicKeyFromSecretKey(scalars[0]),
      derivePublicKeyFromSecretKey(scalars[1]),
      derivePublicKeyFromSecretKey(scalars[2]),
      derivePublicKeyFromSecretKey(scalars[3]),
    ])
    const signing = keys.masterMessageSigningPublicKey
    const fallback = keys.masterFallbackPublicKey
    if (
      [nullifier, incoming, outgoing, tagging, signing, fallback].some(
        (key) => key.isInfinite || !key.isOnCurve(),
      )
    )
      throw new Error()
    const publicKeys = approved.publicKeys
    if (
      !(await hashPublicKey(nullifier)).equals(publicKeys.npkMHash) ||
      !incoming.equals(publicKeys.ivpkM) ||
      !(await hashPublicKey(outgoing)).equals(publicKeys.ovpkMHash) ||
      !(await hashPublicKey(tagging)).equals(publicKeys.tpkMHash) ||
      !(await hashPublicKey(signing)).equals(publicKeys.mspkMHash) ||
      !(await hashPublicKey(fallback)).equals(publicKeys.fbpkMHash) ||
      !(await computeContractAddressFromInstance(approved)).equals(approved.address)
    )
      throw new Error()
    const instance = new SerializableContractInstancePreimage(approved).toBuffer()
    if (instance.length !== 385) throw new Error()
    const partial = await computePartialAddress(approved)
    result[0] = 1
    for (const [index, scalar] of scalars.entries()) {
      const bytes = scalar.toBuffer()
      try {
        bytes.copy(result, 1 + index * 32)
      } finally {
        bytes.fill(0)
      }
    }
    signing.toBuffer().copy(result, 129)
    fallback.toBuffer().copy(result, 193)
    partial.toBuffer().copy(result, 257)
    instance.copy(result, 289)
    return result
  } catch {
    result.fill(0)
    throw new Error("card_privacy_package_invalid")
  }
}
