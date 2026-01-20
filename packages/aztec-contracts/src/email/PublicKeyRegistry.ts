import { bnToLimbStrArray, bnToRedcLimbStrArray } from "@mach-34/noir-bignum-paramgen"
import { decodeJwt } from "./utils.js"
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
  jwk_id: `0x${string}`
}

export type JwkIdAndLimbs = {
  jwk_id: `0x${string}`
  limbs: {
    public_key_limbs: string[]
    public_key_redc_limbs: string[]
  }
}


export class PublicKeyRegistry {
  // currently only google is supported, this is the url to obtain the current public keys that google uses to
  // sign their JWT tokens.
  private url = "https://www.googleapis.com/oauth2/v3/certs"


  /**
   *
   * @param jwt - The clients JWT token from google.
   * @returns The google public key used to sign the JWT (with jwk_id already computed).
   */
  public async getPublicKeyByJwt(jwt: string): Promise<PublicKey> {
    // Destructure the JWT into the header and payload
    const decoded = decodeJwt(jwt)
    // Fetches the current public keys from google (with jwk_id already computed).
    const publicKeys = await this.getPublicKeys()
    // Checks to make sure if the current key identifier returned from the google api is the same one used to sign the JWT.
    const key = publicKeys.find((key) => key.kid === decoded.header.kid)
    if (!key) {
      throw new Error("Public key not found for jwt")
    }
    return key
  }


  /**
   * Derives a jwk_id from the public key components.
   * The jwk_id is what is used to identify the public key from google used in the email registry contract.
   * @param n - The public key modulus.
   * @param e - The public key exponent.
   * @returns The jwk_id.
   */
  public async deriveJwkIdandLimbs(n: Uint8Array, e: Uint8Array): Promise<JwkIdAndLimbs> {
    // Public key modulus as bigint
    const publicKey = Bytes.toBigInt(n)
    // Public key exponent as bigint
    const eBigInt = Bytes.toBigInt(e)
    // Convert the public key to fixed limb representations
    // Montgomery-domain limbs of the modulus, precomputed to avaoid expensive divisions in circuit.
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
    return {
      jwk_id: ("0x" + hash.toString(16).padStart(64, "0")) as `0x${string}`,
      limbs,
    }
  }

  public async getPublicKeys() {
    return this.getPublicKeysByUrl(this.url)
  }

  private async getPublicKeysByUrl(url: string): Promise<PublicKey[]> {
    // Fetches the current public keys from google.
    const response = await fetch(url)
    // console.log("response", response)
    // Gets the cache control header from the response. This is used to determine when to refresh the public keys.
    const cacheControl = response.headers.get("cache-control")
    // console.log("cacheControl", JSON.stringify(cacheControl, null, 2))
    // TODO: here we need to do something in the server with the cache control, have some kind of internal
    // tracker to see when this needs to be called again.
    const data = await response.json()
    // console.log("data", data)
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
      // Compute jwk_id (hash of public key components)
      const {jwk_id, limbs} = await this.deriveJwkIdandLimbs(Base64.toBytes(key.n), Base64.toBytes(key.e))

      return {
        kid: key.kid,
        n: key.n,
        e: key.e,
        limbs,
        jwk_id,
      }
    })
    return await Promise.all(keys)
  }
}
