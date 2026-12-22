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

const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
const HALF_N = SECP256K1_N / 2n

export interface KmsAccountConfig {
  keyArn: string
  region?: string
  client?: Pick<KMSClient, "send">
}

export async function createKmsAccount(config: KmsAccountConfig): Promise<LocalAccount> {
  const client = config.client ?? new KMSClient({ region: config.region ?? process.env.AWS_REGION })
  const keyId = config.keyArn

  const pkResp = await client.send(new GetPublicKeyCommand({ KeyId: keyId }))
  if (!pkResp.PublicKey) throw new Error("KMS GetPublicKey returned no PublicKey")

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

    const sBig = bytesToBigInt(s)
    if (sBig > HALF_N) {
      s = bigIntToBytes32(SECP256K1_N - sBig)
    }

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

function parseSpkiUncompressed(spki: Buffer): Buffer {
  if (spki.length < 65) throw new Error(`SPKI too short: ${spki.length}`)
  const marker = spki[spki.length - 65]
  if (marker !== 0x04) {
    throw new Error(`expected 0x04 uncompressed-point marker at -65, got ${marker}`)
  }
  return spki.subarray(spki.length - 64)
}

function parseDerSignature(der: Buffer): { r: Buffer; s: Buffer } {
  if (der[0] !== 0x30) throw new Error("DER: not a SEQUENCE")
  let offset = 2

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
