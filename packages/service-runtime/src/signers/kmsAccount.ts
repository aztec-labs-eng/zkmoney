/**
 * viem-compatible Account backed by AWS KMS (plan §4.7).
 *
 * The private key never leaves the HSM. This module:
 *
 *   1. Reads the public key from KMS once at construction (cached) and validates
 *      the key spec / signing algorithm so a misconfigured key fails fast.
 *   2. Derives the Ethereum address from the public key.
 *   3. For each sign request: hashes the payload, calls KMS.Sign on the digest,
 *      parses the DER-encoded ECDSA signature, normalizes `s` to the lower half
 *      (Ethereum mandates this), brute-forces the `v` recovery byte (KMS doesn't
 *      return it), and assembles a 65-byte Ethereum signature.
 *
 * The output is a standard 65-byte Ethereum signature that recovers to the
 * derived address. Its (r, s) differ from a local viem signer's because KMS
 * uses a random ECDSA nonce while viem uses deterministic RFC 6979 — so the
 * signature is not byte-identical, but it verifies under the same public key.
 *
 * Ported from ens-gateway's createKmsAccount.
 */

import { KMSClient, GetPublicKeyCommand, SignCommand } from "@aws-sdk/client-kms"
import {
  type Hex,
  type LocalAccount,
  type Signature,
  type TransactionSerializable,
  hashMessage,
  hashTypedData,
  keccak256,
  recoverAddress,
  serializeSignature,
  serializeTransaction,
  toHex,
} from "viem"
import { toAccount } from "viem/accounts"

// secp256k1 curve order, used for low-s normalization.
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
const HALF_N = SECP256K1_N / 2n

export interface KmsAccountConfig {
  /** ARN or KeyId of the KMS key (must be ECC_SECG_P256K1, SIGN_VERIFY usage). */
  keyArn: string
  /** AWS region. Defaults to the AWS_REGION env var. */
  region?: string
  /** Defaults to a KMSClient for `region`. */
  client?: Pick<KMSClient, "send">
}

export async function createKmsAccount(config: KmsAccountConfig): Promise<LocalAccount> {
  const client = config.client ?? new KMSClient({ region: config.region ?? process.env.AWS_REGION })
  const keyId = config.keyArn

  // Fetch the public key once. Cached for the lifetime of this Account.
  const pkResp = await client.send(new GetPublicKeyCommand({ KeyId: keyId }))
  if (!pkResp.PublicKey) throw new Error("KMS GetPublicKey returned no PublicKey")

  // Fail fast on a misconfigured key: a wrong curve/usage would otherwise derive
  // a garbage address that only surfaces at the first (money-signing) Sign call.
  if (pkResp.KeySpec !== "ECC_SECG_P256K1") {
    throw new Error(
      `KMS key ${keyId} has KeySpec ${pkResp.KeySpec ?? "unknown"}, expected ECC_SECG_P256K1`,
    )
  }
  if (pkResp.KeyUsage !== "SIGN_VERIFY") {
    throw new Error(
      `KMS key ${keyId} has KeyUsage ${pkResp.KeyUsage ?? "unknown"}, expected SIGN_VERIFY`,
    )
  }
  if (!pkResp.SigningAlgorithms?.includes("ECDSA_SHA_256")) {
    throw new Error(
      `KMS key ${keyId} does not advertise ECDSA_SHA_256 (got ${
        pkResp.SigningAlgorithms?.join(",") ?? "none"
      })`,
    )
  }

  const xy = parseSpkiUncompressed(Buffer.from(pkResp.PublicKey))
  const publicKey = ("0x04" + xy.toString("hex")) as Hex
  const addressHash = keccak256(toHex(xy))
  const address = ("0x" + addressHash.slice(-40)) as `0x${string}`

  /** Sign a 32-byte digest with KMS, return a 65-byte Ethereum signature. */
  async function signDigest(digest: Uint8Array): Promise<Hex> {
    if (digest.length !== 32) throw new Error(`expected 32-byte digest, got ${digest.length}`)

    const resp = await client.send(
      new SignCommand({
        KeyId: keyId,
        Message: digest,
        MessageType: "DIGEST",
        SigningAlgorithm: "ECDSA_SHA_256",
      }),
    )
    if (!resp.Signature) throw new Error("KMS Sign returned no Signature")

    let { r, s } = parseDerSignature(Buffer.from(resp.Signature))

    // Ethereum mandates low-s (the canonical half). KMS may return either half.
    const sBig = bytesToBigInt(s)
    if (sBig > HALF_N) {
      s = bigIntToBytes32(SECP256K1_N - sBig)
    }

    // KMS doesn't return the recovery byte. Try v=27 and v=28; whichever recovers
    // to our derived address is the correct one.
    const digestHex = toHex(digest)
    for (const yParity of [0, 1] as const) {
      const sig: Signature = {
        r: toHex(r),
        s: toHex(s),
        yParity,
        v: BigInt(27 + yParity),
      }
      const candidate = serializeSignature(sig)
      const recovered = await recoverAddress({ hash: digestHex, signature: candidate })
      if (recovered.toLowerCase() === address.toLowerCase()) {
        return candidate
      }
    }
    throw new Error("KMS signature recovery failed: neither v=27 nor v=28 matches address")
  }

  // viem's `toAccount` returns a fixed field allowlist and drops `publicKey`, even though its
  // `LocalAccount` type declares one — re-attach it rather than let the getter read undefined.
  return Object.assign(
    toAccount({
      address,

      async signMessage({ message }) {
        const hash = hashMessage(message)
        return signDigest(hexToBytes32(hash))
      },

      async signTransaction(tx: TransactionSerializable, opts) {
        const serializer = opts?.serializer ?? serializeTransaction
        const unsigned = await serializer(tx)
        const hash = keccak256(unsigned)
        const sigHex = await signDigest(hexToBytes32(hash))
        const signature = parseSignatureHex(sigHex)
        return (await serializer(tx, signature)) as Hex
      },

      async signTypedData(params) {
        const hash = hashTypedData(params as Parameters<typeof hashTypedData>[0])
        return signDigest(hexToBytes32(hash))
      },
    }),
    { publicKey },
  )
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Pull the 64-byte uncompressed public key (X || Y) out of a DER-encoded
 * SubjectPublicKeyInfo. For ECC_SECG_P256K1 the structure is fixed: the last 65
 * bytes are 0x04 (uncompressed marker) + 32X + 32Y.
 */
function parseSpkiUncompressed(spki: Buffer): Buffer {
  if (spki.length < 65) throw new Error(`SPKI too short: ${spki.length}`)
  const marker = spki[spki.length - 65]
  if (marker !== 0x04) {
    throw new Error(`expected 0x04 uncompressed-point marker at -65, got ${marker}`)
  }
  return spki.subarray(spki.length - 64)
}

/**
 * Parse a DER-encoded ECDSA signature into raw 32-byte r and s components. DER
 * format: 0x30 LEN 0x02 RLEN <r> 0x02 SLEN <s>. r and s may carry a leading
 * 0x00 pad byte (when their MSB would otherwise be ≥0x80, i.e. look negative).
 */
function parseDerSignature(der: Buffer): { r: Buffer; s: Buffer } {
  if (der[0] !== 0x30) throw new Error("DER: not a SEQUENCE")
  let offset = 2 // skip SEQUENCE tag + length

  if (der[offset] !== 0x02) throw new Error("DER: r is not an INTEGER")
  const rLen = der.readUInt8(offset + 1)
  const r = der.subarray(offset + 2, offset + 2 + rLen)
  offset += 2 + rLen

  if (der[offset] !== 0x02) throw new Error("DER: s is not an INTEGER")
  const sLen = der.readUInt8(offset + 1)
  const s = der.subarray(offset + 2, offset + 2 + sLen)

  return { r: leftPad32(stripLeadingZeros(r)), s: leftPad32(stripLeadingZeros(s)) }
}

function stripLeadingZeros(b: Buffer): Buffer {
  let i = 0
  while (i < b.length - 1 && b[i] === 0x00) i++
  return b.subarray(i)
}

function leftPad32(b: Buffer): Buffer {
  if (b.length === 32) return b
  if (b.length > 32) throw new Error(`integer too long for 32 bytes: ${b.length}`)
  const out = Buffer.alloc(32)
  b.copy(out, 32 - b.length)
  return out
}

function bytesToBigInt(b: Buffer): bigint {
  return BigInt("0x" + b.toString("hex"))
}

function bigIntToBytes32(v: bigint): Buffer {
  return Buffer.from(v.toString(16).padStart(64, "0"), "hex")
}

function hexToBytes32(hex: Hex): Uint8Array {
  const stripped = hex.startsWith("0x") ? hex.slice(2) : hex
  return Uint8Array.from(Buffer.from(stripped, "hex"))
}

function parseSignatureHex(sigHex: Hex): Signature {
  const stripped = sigHex.startsWith("0x") ? sigHex.slice(2) : sigHex
  if (stripped.length !== 130)
    throw new Error(`expected 65-byte signature, got ${stripped.length / 2}`)
  const r = ("0x" + stripped.slice(0, 64)) as Hex
  const s = ("0x" + stripped.slice(64, 128)) as Hex
  const v = parseInt(stripped.slice(128, 130), 16)
  return { r, s, v: BigInt(v), yParity: v - 27 } as Signature
}
