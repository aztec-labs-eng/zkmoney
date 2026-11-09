/**
 * The pot's keys. Members share the pot's secret, which gives them its privacy keys; its address
 * commits to message-signing and fallback keys nobody holds, so no one can sign as the pot (the
 * `Pot` contract doc says why). The address is a function of the class and the secret: salt 0, no
 * initializer, so a member derives it rather than taking it from whoever shared the pot.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { Point } from "@aztec-labs/foundation/curves/grumpkin"
import type { PXE } from "@aztec-labs/pxe/client/lazy"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import {
  CompleteAddress,
  computePartialAddress,
  getContractInstanceFromInstantiationParams,
} from "@aztec-labs/stdlib/contract"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import { PublicKeys, deriveKeys, hashPublicKey } from "@aztec-labs/stdlib/keys"
import type { PublicKey } from "@aztec-labs/stdlib/keys"

/** "POTK". Frozen: it fixes every pot's address. */
const POT_KEY_SEPARATOR = 0x504f544b

/** What `PXE.registerAccount` takes: four secret keys, and the public signing and fallback keys. */
export type PotAccountKeys = Parameters<PXE["registerAccount"]>[0]

/** A point no one knows the discrete log of: the first on-curve x hashed from `label`. */
async function unsignableKey(label: number): Promise<PublicKey> {
  for (let i = 0n; ; i++) {
    const x = await poseidon2HashWithSeparator([new Fr(label), new Fr(i)], POT_KEY_SEPARATOR)
    if (await Point.YFromX(x)) return Point.fromXAndSign(x, true)
  }
}

export function potSigningKey(): Promise<PublicKey> {
  return unsignableKey(1)
}

export function potFallbackKey(): Promise<PublicKey> {
  return unsignableKey(2)
}

/**
 * The privacy keys `deriveKeys` makes of `potSecret`, with the fixed signing and fallback keys. The
 * signing key `deriveKeys` also makes is not the pot's, so it signs for nothing.
 */
export async function potPublicKeys(potSecret: Fr): Promise<PublicKeys> {
  const [{ publicKeys: own }, signing, fallback] = await Promise.all([
    deriveKeys(potSecret),
    potSigningKey(),
    potFallbackKey(),
  ])
  return new PublicKeys(
    own.npkMHash,
    own.ivpkM,
    own.ovpkMHash,
    own.tpkMHash,
    await hashPublicKey(signing),
    await hashPublicKey(fallback),
  )
}

export async function potInstance(
  artifact: ContractArtifact,
  potSecret: Fr,
): Promise<ContractInstanceWithAddress> {
  return getContractInstanceFromInstantiationParams(artifact, {
    salt: Fr.ZERO,
    publicKeys: await potPublicKeys(potSecret),
  })
}

export async function potAccountKeys(potSecret: Fr): Promise<PotAccountKeys> {
  const [keys, signing, fallback] = await Promise.all([
    deriveKeys(potSecret),
    potSigningKey(),
    potFallbackKey(),
  ])
  return {
    masterNullifierHidingSecretKey: keys.masterNullifierHidingSecretKey,
    masterIncomingViewingSecretKey: keys.masterIncomingViewingSecretKey,
    masterOutgoingViewingSecretKey: keys.masterOutgoingViewingSecretKey,
    masterTaggingSecretKey: keys.masterTaggingSecretKey,
    masterMessageSigningPublicKey: signing,
    masterFallbackPublicKey: fallback,
  }
}

/**
 * What the TEE needs to sign a spend of the pot's own notes: the pot's address preimage and its
 * nullifier hiding key. A note of any other owner fails.
 */
export async function potSpendMetadataResolver(
  instance: ContractInstanceWithAddress,
  potSecret: Fr,
): Promise<SpendMetadataResolver> {
  const [ownerAddressPreimage, { masterNullifierHidingSecretKey }] = await Promise.all([
    CompleteAddress.fromPublicKeysAndPartialAddress(
      await potPublicKeys(potSecret),
      await computePartialAddress(instance),
    ),
    deriveKeys(potSecret),
  ])
  return async (nullified) => {
    if (!nullified.owner.equals(instance.address)) {
      throw new Error(`a pot spend nullified a note of ${nullified.owner}, not the pot`)
    }
    return {
      creationTxHash: nullified.creationTxHash,
      ownerAddressPreimage,
      masterNullifierHidingKey: masterNullifierHidingSecretKey,
    }
  }
}

/** Registers the pot as an account of `pxe`, so it finds and spends the pot's notes. */
export async function registerPotKeys(
  pxe: Pick<PXE, "registerAccount">,
  instance: ContractInstanceWithAddress,
  potSecret: Fr,
): Promise<void> {
  const registered = await pxe.registerAccount(
    await potAccountKeys(potSecret),
    await computePartialAddress(instance),
  )
  if (!registered.address.equals(instance.address)) {
    throw new Error("the pot's keys do not derive its address")
  }
}
