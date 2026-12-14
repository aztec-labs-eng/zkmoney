import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import { DOMAIN_CARD, DOMAIN_TXN } from "./constants.js"

const CHUNK = 31

/**
 * A provider ID string as one field: `poseidon2([length, ...chunks])` over the UTF-8 bytes, 31 bytes
 * to a chunk, each chunk read as a big-endian number.
 */
export async function idField(id: string): Promise<Fr> {
  const bytes = new TextEncoder().encode(id)
  const chunks: Fr[] = []
  for (let i = 0; i < bytes.length; i += CHUNK) {
    let n = 0n
    for (const b of bytes.slice(i, i + CHUNK)) n = (n << 8n) | BigInt(b)
    chunks.push(new Fr(n))
  }
  return poseidon2Hash([new Fr(BigInt(bytes.length)), ...chunks])
}

/** `poseidon2([DOMAIN_CARD, provider_no, idField(provider_card_id)])`. */
export async function cardKey(providerNo: bigint, providerCardId: string): Promise<Fr> {
  return poseidon2Hash([new Fr(DOMAIN_CARD), new Fr(providerNo), await idField(providerCardId)])
}

/** `poseidon2([DOMAIN_TXN, provider_no, idField(provider_txn_id)])`. */
export async function txnKey(providerNo: bigint, providerTxnId: string): Promise<Fr> {
  return poseidon2Hash([new Fr(DOMAIN_TXN), new Fr(providerNo), await idField(providerTxnId)])
}

/** Token base units from a number of cents: `cents * 10^(decimals - 2)`. */
export function centsToBase(cents: bigint, decimals: number): bigint {
  if (decimals < 2) throw new Error("card.decimals")
  return cents * 10n ** BigInt(decimals - 2)
}

/** Whole cents from token base units, rounded down. */
export function baseToCents(base: bigint, decimals: number): bigint {
  if (decimals < 2) throw new Error("card.decimals")
  return base / 10n ** BigInt(decimals - 2)
}
