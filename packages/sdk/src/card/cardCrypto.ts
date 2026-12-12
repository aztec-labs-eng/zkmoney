import { sha256 } from "@noble/hashes/sha256"
import { utf8ToBytes } from "@noble/hashes/utils"
import { Fr, type GrumpkinScalar } from "@aztec-labs/aztec.js/fields"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { Schnorr } from "@aztec-labs/foundation/crypto/schnorr"

/** Must match `contracts/card_vault/src/sig.nr` and the Card System's `crypto.ts`. */
export const RECOVER_SEPARATOR = 0x7265636f
/** Must match the Card System's `card_api.ts`. */
export const CARD_SEPARATOR = 0x63617264

const schnorr = new Schnorr()

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")

/** The hash that an API request signs: method, path, body and time, reduced into one field. */
export function requestHash(method: string, path: string, body: string, time: string): Fr {
  const bodyHash = hex(sha256(utf8ToBytes(body)))
  return Fr.fromBufferReduce(Buffer.from(sha256(utf8ToBytes(`${method}\n${path}\n${time}\n${bodyHash}`))))
}

/** The `x-signature` header value of a Card System request. */
export async function signRequest(
  key: GrumpkinScalar,
  method: string,
  path: string,
  body: string,
  time: string,
): Promise<string> {
  return (await schnorr.constructSignature(requestHash(method, path, body, time), key)).toString()
}

/** What the recovery key signs to name a new controller of the Vault. */
export function recoverMessage(vault: Fr, newController: Fr, nonce: Fr): Promise<Fr> {
  return poseidon2HashWithSeparator([vault, newController, nonce], RECOVER_SEPARATOR)
}

/** The four limbs of a Schnorr signature over `message`, as the Vault's `recover` takes them. */
export async function signLimbs(key: GrumpkinScalar, message: Fr): Promise<Fr[]> {
  return (await schnorr.constructSignature(message, key)).toLimbFields()
}

/** The commitment that the Vault stores for a card: no observer can link it to the card. */
export async function cardCommitment(provider: string, cardId: string, salt: Fr): Promise<Fr> {
  const id = Fr.fromBufferReduce(Buffer.from(sha256(utf8ToBytes(`${provider}:${cardId}`))))
  return poseidon2HashWithSeparator([id, salt], CARD_SEPARATOR)
}
