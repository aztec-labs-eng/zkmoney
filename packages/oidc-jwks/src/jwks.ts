import { createHash } from "node:crypto"
import { Base64, Bytes } from "ox"
import { z } from "zod"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import {
  bnToLimbStrArray,
  computeBarrettReductionParameter,
  splitInto120BitLimbs,
} from "./bigNumParamGen.js"

const NUM_BITS = 2048

export type Jwk = {
  kty: string
  kid: string
  n: string
  e: string
  use?: string
  alg?: string
}

export type DerivedJwk = Jwk & {
  jwk_id: `0x${string}`
}

const jwkSchema = z.object({
  kty: z.string(),
  kid: z.string(),
  n: z.string(),
  e: z.string(),
  use: z.string().optional(),
  alg: z.string().optional(),
})

const jwksSchema = z.object({
  keys: z.array(jwkSchema),
})

/**
 * Barrett reduction parameter limbs for a 2048-bit RSA modulus.
 * Output is the on-chain identity — must stay byte-for-byte equal to the SDK's copy.
 */
function computeBarrettRedcLimbs(modulus: bigint): string[] {
  const barrettParam = computeBarrettReductionParameter(modulus, NUM_BITS)
  const limbs = splitInto120BitLimbs(barrettParam, NUM_BITS)
  return limbs.map((limb) => "0x" + limb.toString(16))
}

/**
 * Derive the on-chain `jwk_id` from an RSA key's `n` and `e` byte arrays.
 * poseidon2 over the modulus limbs, the Barrett reduction limbs, and `e`.
 * The output is the on-chain allowlist identity — pinned by a golden vector
 * shared with the SDK's `PublicKeyRegistry.deriveJwkId`.
 */
export function deriveJwkId(n: Uint8Array, e: Uint8Array): `0x${string}` {
  const publicKey = Bytes.toBigInt(n)
  const eBigInt = Bytes.toBigInt(e)
  const limbs = {
    public_key_limbs: bnToLimbStrArray(publicKey, NUM_BITS),
    public_key_redc_limbs: computeBarrettRedcLimbs(publicKey),
  }

  const allLimbs: bigint[] = [
    ...limbs.public_key_limbs.map((x) => BigInt(x)),
    ...limbs.public_key_redc_limbs.map((x) => BigInt(x)),
    eBigInt,
  ]

  const hash = poseidon2Hash(allLimbs)
  return ("0x" + hash.toString(16).padStart(64, "0")) as `0x${string}`
}

/**
 * Fetch and validate a JWKS document, returning signing keys deduped by derived `jwk_id`.
 *
 * Filters to RSA signing keys (`use === "sig"` / `alg === "RS256"`) but tolerates
 * absent `use`/`alg` (many keys omit them). Returns an empty array for `{"keys":[]}` —
 * the caller decides whether an empty set is an anomaly. Throws on a non-2xx response
 * or an unparseable / malformed body (zod).
 */
export async function fetchJwks(jwksUri: string): Promise<DerivedJwk[]> {
  const response = await fetch(jwksUri)
  if (!response.ok) {
    throw new Error(`JWKS fetch failed: ${response.status} ${response.statusText} (${jwksUri})`)
  }
  const data = await response.json()
  const { keys } = jwksSchema.parse(data)

  const signing = keys.filter(
    (key) => (key.use === undefined || key.use === "sig") && (key.alg === undefined || key.alg === "RS256"),
  )

  const byId = new Map<string, DerivedJwk>()
  for (const key of signing) {
    const jwk_id = deriveJwkId(Base64.toBytes(key.n), Base64.toBytes(key.e))
    if (!byId.has(jwk_id)) {
      byId.set(jwk_id, { ...key, jwk_id })
    }
  }
  return [...byId.values()]
}

/**
 * Canonical per-issuer fingerprint over a set of derived `jwk_id`s:
 * SHA-256 over the sorted, deduped, lowercased-hex id set, joined by newlines.
 * Order- and whitespace-tolerant; reproducible across the probe (Node) and committer.
 */
export function fingerprint(jwkIds: string[]): string {
  const normalized = [...new Set(jwkIds.map((id) => id.toLowerCase()))].sort()
  return createHash("sha256").update(normalized.join("\n")).digest("hex")
}
