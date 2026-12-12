import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import { sha256 } from "@noble/hashes/sha2"
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils"

/** The provider (Rain) is provider 1 in the Vault's card hash. */
const PROVIDER_ID = 1n

/**
 * `poseidon2(provider_id, provider_card_id, salt)`. The card ID is the first 31 bytes of
 * `sha256(provider card ID)` as a field. The Vault holds the hash in a card note, so on-chain
 * data names no card.
 */
export async function cardHash(providerCardId: string, salt: Fr): Promise<Fr> {
  const id = new Fr(BigInt(`0x${bytesToHex(sha256(utf8ToBytes(providerCardId))).slice(0, 62)}`))
  return poseidon2Hash([new Fr(PROVIDER_ID), id, salt])
}

/** The Card API names a card `card_<provider card ID>`. */
export const providerCardIdOf = (cardId: string) => cardId.replace(/^card_/, "")
