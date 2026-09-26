/**
 * kms-eth.mjs — turn a KMS secp256k1 key into a viem account.
 *
 * KMS holds the private key and only ever hands back a DER-encoded ECDSA
 * signature over a digest. Ethereum needs (r, s, yParity) with low-s. This
 * module bridges the two: sign the tx digest with `aws kms sign`, parse the
 * DER, normalize s per EIP-2, and recover the yParity by matching the known
 * address. The result is a plain viem account usable with any wallet client.
 *
 * Signing shells out to the AWS CLI (same credential resolution as
 * kms-eoa-address.mjs) so no AWS SDK dependency is needed.
 */

import { execFileSync } from "node:child_process"
import { writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { createRequire } from "node:module"

const require = createRequire(new URL("../../packages/backend/account-service/package.json", import.meta.url))
const {
  keccak256,
  toHex,
  getAddress,
  numberToHex,
  hexToBytes,
  recoverAddress,
  serializeTransaction,
  serializeSignature,
  hashMessage,
  hashTypedData,
} = require("viem")
const { toAccount } = require("viem/accounts")
const { hashAuthorization } = require("viem/utils")

// secp256k1 group order.
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n

export function resolveRegion(keyId) {
  const arnRegion = /^arn:aws:kms:([a-z0-9-]+):/.exec(keyId)?.[1]
  return process.env.AWS_REGION ?? arnRegion ?? "eu-west-2"
}

// Synchronous sleep — execFileSync is sync, so backoff must be too.
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

// Retryable KMS errors: throttling and transient service faults. NOT
// AccessDenied / KMSInvalidState (BYOK not imported) — those won't self-heal.
const TRANSIENT = /Throttl|TooManyRequests|LimitExceeded|KMSInternal|InternalFailure|ServiceUnavailable|RequestTimeout|Rate exceeded/i

function awsKms(args, { retries = 5 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const out = execFileSync("aws", ["kms", ...args, "--output", "json"], {
        stdio: ["ignore", "pipe", "pipe"],
      })
      return JSON.parse(out.toString())
    } catch (err) {
      const stderr = (err.stderr?.toString() ?? "") + (err.message ?? "")
      if (attempt >= retries || !TRANSIENT.test(stderr)) {
        if (err.stderr) process.stderr.write(err.stderr)
        throw err
      }
      const backoff = Math.min(200 * 2 ** attempt, 4000) + Math.floor(Math.random() * 200)
      process.stderr.write(`KMS ${args[0]} transient error; retry ${attempt + 1}/${retries} in ${backoff}ms\n`)
      sleepSync(backoff)
    }
  }
}

// Uncompressed public key (X || Y) → checksummed Ethereum address.
export function deriveKmsAddress(keyId, region = resolveRegion(keyId)) {
  const json = awsKms(["get-public-key", "--key-id", keyId, "--region", region])
  if (!json.PublicKey) throw new Error("KMS get-public-key response missing PublicKey")
  const spki = Buffer.from(json.PublicKey, "base64")
  if (spki.length < 65 || spki[spki.length - 65] !== 0x04) {
    throw new Error(`unexpected SPKI (len ${spki.length}); no 0x04 uncompressed-point marker`)
  }
  const xy = spki.subarray(spki.length - 64)
  return getAddress("0x" + keccak256(toHex(xy)).slice(-40))
}

// Minimal DER ECDSA parser: 30 <len> 02 <rlen> r 02 <slen> s.
function parseDerSig(der) {
  let o = 0
  if (der[o++] !== 0x30) throw new Error("bad DER: expected SEQUENCE")
  o++ // total length (signature is short-form)
  if (der[o++] !== 0x02) throw new Error("bad DER: expected INTEGER r")
  const rLen = der[o++]
  const r = BigInt("0x" + der.subarray(o, o + rLen).toString("hex"))
  o += rLen
  if (der[o++] !== 0x02) throw new Error("bad DER: expected INTEGER s")
  const sLen = der[o++]
  const s = BigInt("0x" + der.subarray(o, o + sLen).toString("hex"))
  return { r, s }
}

function kmsSignDigest(keyId, region, digestHex) {
  const tmp = join(tmpdir(), `kms-digest-${randomUUID()}.bin`)
  writeFileSync(tmp, Buffer.from(hexToBytes(digestHex)))
  try {
    const json = awsKms([
      "sign",
      "--key-id", keyId,
      "--region", region,
      "--message", `fileb://${tmp}`,
      "--message-type", "DIGEST",
      "--signing-algorithm", "ECDSA_SHA_256",
    ])
    if (!json.Signature) throw new Error("KMS sign response missing Signature")
    let { r, s } = parseDerSig(Buffer.from(json.Signature, "base64"))
    if (s > N / 2n) s = N - s // EIP-2 low-s
    return { r, s }
  } finally {
    rmSync(tmp, { force: true })
  }
}

/**
 * Build a viem account backed by a KMS key. `keyId` is a key ARN, key ID, or
 * alias. Only signTransaction is needed to send ETH; message/typed-data
 * signing are wired up too.
 */
export function createKmsAccount({ keyId, region = resolveRegion(keyId) }) {
  const address = deriveKmsAddress(keyId, region)

  async function signHash(hash) {
    const { r, s } = kmsSignDigest(keyId, region, hash)
    const rHex = numberToHex(r, { size: 32 })
    const sHex = numberToHex(s, { size: 32 })
    for (const yParity of [0, 1]) {
      const recovered = await recoverAddress({ hash, signature: { r: rHex, s: sHex, yParity } })
      if (recovered.toLowerCase() === address.toLowerCase()) {
        return { r: rHex, s: sHex, yParity, v: BigInt(27 + yParity) }
      }
    }
    throw new Error("no recovery id matched the KMS address — wrong key or corrupt signature")
  }

  return toAccount({
    address,
    async signTransaction(transaction, { serializer = serializeTransaction } = {}) {
      // EIP-4844: the signed payload is the tx body without the blob sidecars
      // (the network wrapper). Hashing the wrapped form yields a wrong sender.
      const signable = transaction.type === "eip4844" ? { ...transaction, sidecars: false } : transaction
      return serializer(transaction, await signHash(keccak256(serializer(signable))))
    },
    async sign({ hash }) {
      return serializeSignature(await signHash(hash))
    },
    async signMessage({ message }) {
      return serializeSignature(await signHash(hashMessage(message)))
    },
    async signTypedData(typedData) {
      return serializeSignature(await signHash(hashTypedData(typedData)))
    },
    async signAuthorization(authorization) {
      // EIP-7702: sign the authorization tuple, returning a signed authorization.
      return { ...authorization, ...(await signHash(hashAuthorization(authorization))) }
    },
  })
}
