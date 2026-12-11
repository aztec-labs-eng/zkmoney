/**
 * The account proof that each call to a Card System service carries. The account's address secret is
 * `preaddress + ivsk`, so a Schnorr signature by that secret proves knowledge of the account's keys. This ports
 * `signAccountProof` of the card repository's `core/src/account_proof.ts`, and the server's verifier checks it.
 */
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import { Schnorr, SchnorrSignature } from "@aztec-labs/foundation/crypto/schnorr"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  computeAddress,
  computeAddressSecret,
  computePreaddress,
  deriveKeys,
} from "@aztec-labs/stdlib/keys"

/** Domain separator for the account proof: ASCII "cardaut". */
export const DOM_AUTH = 0x63617264617574n

/** The longest validity that the server accepts: 10 minutes. */
export const MAX_PROOF_LIFETIME_SECONDS = 600n

/** The proof that a client sends with each call. All fields are hex strings, but `expiry` (decimal seconds). */
export interface AccountProof {
  address: string
  nonce: string
  /** UTC seconds. */
  expiry: string
  /** 64-byte Schnorr signature (s, e) as hex. */
  signature: string
}

/** What the signer needs of the account: the secret that its keys derive from, and its partial address. */
export interface ProofAccount {
  secretKey: Fr
  partialAddress: Fr
}

export function accountProofMessage(address: Fr, nonce: Fr, expiry: bigint): Promise<Fr> {
  return poseidon2Hash([new Fr(DOM_AUTH), address, nonce, new Fr(expiry)])
}

export async function signAccountProof(
  account: ProofAccount,
  nonce: Fr,
  expiry: bigint,
): Promise<AccountProof> {
  const keys = await deriveKeys(account.secretKey)
  const preaddress = await computePreaddress(await keys.publicKeys.hash(), account.partialAddress)
  const addressSecret = await computeAddressSecret(preaddress, keys.masterIncomingViewingSecretKey)
  const address = (await computeAddress(keys.publicKeys, account.partialAddress)).toField()
  const message = await accountProofMessage(address, nonce, expiry)
  const signature = await new Schnorr().constructSignature(message, addressSecret)
  return {
    address: address.toString(),
    nonce: nonce.toString(),
    expiry: expiry.toString(),
    signature: `0x${signature.toBuffer().toString("hex")}`,
  }
}

export type ProofVerdict =
  | { ok: true; address: string; nonce: string; expirySec: bigint }
  | { ok: false; reason: "malformed" | "expired" | "too_far" | "bad_signature" }

/**
 * The server's verifier, as the card repository has it. The wallet keeps it for its own tests: a proof that this
 * accepts is a proof the services accept.
 */
export async function verifyAccountProof(proof: AccountProof, nowSec: bigint): Promise<ProofVerdict> {
  let address: Fr
  let nonce: Fr
  let expiry: bigint
  let signature: SchnorrSignature
  try {
    address = Fr.fromHexString(proof.address)
    nonce = Fr.fromHexString(proof.nonce)
    expiry = BigInt(proof.expiry)
    const hex = proof.signature.replace(/^0x/, "")
    if (hex.length !== 128) return { ok: false, reason: "malformed" }
    signature = new SchnorrSignature(Buffer.from(hex, "hex"))
  } catch {
    return { ok: false, reason: "malformed" }
  }
  if (expiry < nowSec) return { ok: false, reason: "expired" }
  if (expiry > nowSec + MAX_PROOF_LIFETIME_SECONDS) return { ok: false, reason: "too_far" }
  try {
    const point = await AztecAddress.fromFieldUnsafe(address).toAddressPoint()
    const message = await accountProofMessage(address, nonce, expiry)
    if (!(await new Schnorr().verifySignature(message, point, signature)))
      return { ok: false, reason: "bad_signature" }
  } catch {
    return { ok: false, reason: "bad_signature" }
  }
  return { ok: true, address: address.toString(), nonce: nonce.toString(), expirySec: expiry }
}
