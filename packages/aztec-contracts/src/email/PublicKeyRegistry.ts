import { bnToLimbStrArray, bnToRedcLimbStrArray } from "@mach-34/noir-bignum-paramgen"
import { decodeAppleJwt, decodeJwt } from "./utils.js"
import { Base64, Bytes } from "ox"
import { z } from "zod"
import { poseidon2Hash } from "@zkpassport/poseidon2"

export type PublicKey = {
  kid: string
  n: string
  e: string
  limbs: {
    public_key_limbs: string[]
    public_key_redc_limbs: string[]
  }
  jwk_id?: `0x${string}`
}

export type EmailRegistryInfo = {
  address: string
  chainId: number
  deploymentHash?: string
}

export class PublicKeyRegistry {
  // used in emailRegistry.ts
  public async getPublicKeyByJwt(jwt: string) {
    const decoded = decodeJwt(jwt)
    const publicKeys = await this.getPublicKeys()
    // First find the key by kid
    const key = publicKeys.find((key) => key.kid === decoded.header.kid)
    if (!key) {
      throw new Error("Public key not found for jwt")
    }
    // Then derive the jwk_id from the key's n and e
    const jwk_id = await this.deriveJwkId(Base64.toBytes(key.n), Base64.toBytes(key.e))
    // Update the key with its jwk_id
    return {
      ...key,
      jwk_id,
    }
  }

  public async getPublicKeyByAppleJwt(jwt: string) {
    const decoded = decodeAppleJwt(jwt)
    const publicKeys = await this.getApplePublicKeys()
    const key = publicKeys.find((key) => key.kid === decoded.header.kid)
    if (!key) {
      throw new Error("Apple public key not found for jwt")
    }
    const jwk_id = await this.deriveJwkId(Base64.toBytes(key.n), Base64.toBytes(key.e))
    return {
      ...key,
      jwk_id,
    }
  }

  // used in deployEmailRegistry.ts
  public async deriveJwkId(n: Uint8Array, e: Uint8Array): Promise<`0x${string}`> {
    const publicKey = Bytes.toBigInt(n)
    const eBigInt = Bytes.toBigInt(e)
    const limbs = {
      public_key_limbs: bnToLimbStrArray(publicKey),
      public_key_redc_limbs: bnToRedcLimbStrArray(publicKey),
    }

    // Convert all limbs to bigints and concatenate with e
    const allLimbs: bigint[] = [
      ...limbs.public_key_limbs.map((x) => BigInt(x)),
      ...limbs.public_key_redc_limbs.map((x) => BigInt(x)),
      eBigInt,
    ]

    const hash = poseidon2Hash(allLimbs)
    return ("0x" + hash.toString(16).padStart(64, "0")) as `0x${string}`
  }

  public async getPublicKeys() {
    const [google, apple] = await Promise.all([
      this.getGooglePublicKeys(),
      this.getApplePublicKeys(),
    ])
    return [...google, ...apple]
  }

  public async getGooglePublicKeys() {
    return this.getPublicKeysByUrl("https://www.googleapis.com/oauth2/v3/certs")
  }

  public async getApplePublicKeys() {
    return this.getPublicKeysByUrl("https://appleid.apple.com/auth/keys")
  }

  private async getPublicKeysByUrl(url: string): Promise<PublicKey[]> {
    const response = await fetch(url)
    const data = await response.json()
    const res = z
      .object({
        keys: z.array(
          z.object({
            kid: z.string(),
            n: z.string(),
            e: z.string(),
          }),
        ),
      })
      .parse(data)
    const keys = res.keys.map(async (key) => {
      const publicKey = Bytes.toBigInt(Base64.toBytes(key.n))
      const limbs = {
        public_key_limbs: bnToLimbStrArray(publicKey),
        public_key_redc_limbs: bnToRedcLimbStrArray(publicKey),
      }
      const jwk_id = await this.deriveJwkId(Base64.toBytes(key.n), Base64.toBytes(key.e))
      return {
        kid: key.kid,
        n: key.n,
        e: key.e,
        limbs,
        jwk_id,
      } as PublicKey
    })
    return await Promise.all(keys)
  }
}
