/**
 * Grumpkin ECDH encryption for sender-discovery privacy.
 *
 * Encrypts a sender's address so only the intended recipient can decrypt it.
 * Uses the recipient's tagging public key (Grumpkin curve) for ECDH key agreement,
 * then XChaCha20-Poly1305 for authenticated encryption.
 *
 * Shared by mobile sender (encrypt) and SDK receiver (decrypt).
 */

import { sha256 } from "@noble/hashes/sha256"
import { bytesToHex, randomBytes } from "@noble/hashes/utils"
import { xchacha20poly1305 } from "@noble/ciphers/chacha"
import { Grumpkin } from "@aztec/foundation/crypto/grumpkin"
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512"
import { GrumpkinScalar, Point } from "@aztec/foundation/curves/grumpkin"
import { Fr } from "@aztec/foundation/curves/bn254"
import { DomainSeparator } from "@aztec/constants"

const DOMAIN_SEPARATOR = "OBSIDION_SENDER_DISCOVERY:"

/**
 * Compute a domain-separated hash of an address.
 * SHA256("OBSIDION_SENDER_DISCOVERY:" + address.toLowerCase()) → 64-char hex.
 */
export function computeSenderHash(address: string): string {
  const input = DOMAIN_SEPARATOR + address.toLowerCase()
  const hash = sha256(new TextEncoder().encode(input))
  return bytesToHex(hash)
}

/**
 * Encrypt a sender address for a specific recipient using Grumpkin ECDH.
 *
 * Output format (base64): ephemeralPubCompressed (32B) || nonce (24B) || ciphertext
 *
 * @param senderAddress - The sender's L2 address (plaintext)
 * @param recipientPubKey - Recipient's tagging public key (Grumpkin Point)
 * @returns Base64-encoded encrypted payload
 */
export async function grumpkinEncrypt(
  senderAddress: string,
  recipientPubKey: Point,
): Promise<string> {
  // 1. Generate ephemeral keypair
  const ephemeralKey = GrumpkinScalar.random()
  const ephemeralPub = await Grumpkin.mul(Grumpkin.generator, ephemeralKey)

  // 2. ECDH: shared secret = ephemeralKey * recipientPubKey
  const sharedPoint = await Grumpkin.mul(recipientPubKey, ephemeralKey)
  const symmetricKey = sha256(sharedPoint.x.toBuffer())

  // 3. Encrypt sender address
  const nonce = randomBytes(24)
  const plaintext = new TextEncoder().encode(senderAddress)
  const ciphertext = xchacha20poly1305(symmetricKey, nonce).encrypt(plaintext)

  // 4. Pack: ephemeralPub (32B compressed) || nonce (24B) || ciphertext
  const ephemeralPubBuf = ephemeralPub.toCompressedBuffer()
  const payload = new Uint8Array(32 + 24 + ciphertext.length)
  payload.set(new Uint8Array(ephemeralPubBuf.buffer, ephemeralPubBuf.byteOffset, 32), 0)
  payload.set(nonce, 32)
  payload.set(ciphertext, 56)

  return Buffer.from(payload).toString("base64")
}

/**
 * Decrypt an encrypted sender address using the recipient's tagging secret key.
 *
 * @param encryptedSender - Base64-encoded payload from grumpkinEncrypt
 * @param mySecretKey - Recipient's tagging secret key (GrumpkinScalar)
 * @returns Decrypted sender address string
 * @throws If ciphertext is tampered, ephemeral key is invalid, or format is wrong
 */
export async function grumpkinDecrypt(
  encryptedSender: string,
  mySecretKey: GrumpkinScalar,
): Promise<string> {
  const payload = Buffer.from(encryptedSender, "base64")

  if (payload.length < 32 + 24 + 1) {
    throw new Error("Invalid encrypted sender payload: too short")
  }

  // 1. Parse: ephemeralPub (32B) | nonce (24B) | ciphertext
  const ephemeralPubBuf = payload.subarray(0, 32)
  const nonce = payload.subarray(32, 56)
  const ciphertext = payload.subarray(56)

  // 2. Reconstruct ephemeral public key (validates curve membership)
  const ephemeralPub = await Point.fromCompressedBuffer(Buffer.from(ephemeralPubBuf))

  // 3. ECDH: shared secret = mySecretKey * ephemeralPub
  const sharedPoint = await Grumpkin.mul(ephemeralPub, mySecretKey)
  const symmetricKey = sha256(sharedPoint.x.toBuffer())

  // 4. Decrypt
  const decrypted = xchacha20poly1305(symmetricKey, nonce).decrypt(ciphertext)
  return new TextDecoder().decode(decrypted)
}

/**
 * Derive the tagging secret key from the account's master secret.
 * Uses the standard Aztec derivation: sha512ToGrumpkinScalar([secretKey, DomainSeparator.TSK_M]).
 *
 * @param secretKey - The account's master secret key (Fr)
 * @returns The derived tagging secret key (GrumpkinScalar)
 */
export function deriveTaggingSecretKey(secretKey: Fr): GrumpkinScalar {
  return sha512ToGrumpkinScalar([secretKey, DomainSeparator.TSK_M])
}
