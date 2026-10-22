/**
 * A private donation reaches a pot through a one-time `DonationRelay` instance: the donor funds it in
 * one transaction and it pays the pot in the next, so the pot's `Transfer` names the instance, never
 * the donor. Its secret comes from the donor's master secret, the pot and a counter, so a wallet
 * restored from its secret can still finish a donation it started.
 */
import { Fr } from "@aztec/aztec.js/fields"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  type ContractInstanceWithAddress,
  getContractInstanceFromInstantiationParams,
} from "@aztec/stdlib/contract"
import { derivePaylinkKeys, type PaylinkKeyMaterial } from "./paylinkKeys.js"
import { canonicalHash } from "./potSigning.js"

const DONATION_RELAY_DOMAIN = "obsidion/donation-relay:1"

/** The relay secret for the donor's `k`th donation to `pot`. */
export function donationRelaySecret(masterSecret: Fr, pot: AztecAddress, k: number): Fr {
  if (!Number.isSafeInteger(k) || k < 0) throw new Error("bad donation counter")
  return canonicalHash(DONATION_RELAY_DOMAIN, [masterSecret.toString(), pot.toString(), String(k)])
}

/** The relay instance a secret makes, and the keys its PXE needs to spend what it holds. */
export async function deriveDonationRelay(
  secret: Fr,
  artifact: ContractArtifact,
): Promise<{ instance: ContractInstanceWithAddress; keys: PaylinkKeyMaterial }> {
  // A relay has no fallback key: nobody but the donor's wallet ever acts for it.
  const keys = await derivePaylinkKeys({ secretKey: secret, fallbackKeyHash: Fr.ZERO })
  const instance = await getContractInstanceFromInstantiationParams(artifact, {
    salt: new Fr(0n),
    publicKeys: keys.publicKeys,
  })
  return { instance, keys }
}
