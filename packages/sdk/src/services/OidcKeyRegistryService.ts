import { poseidon2Hash } from "@zkpassport/poseidon2"
import { DEFAULT_CONTRACTS, OidcKeyRegistryContract } from "@obsidion/contracts"
import {
  EmailRegistryStoreClient,
  poseidon2HashPackedString,
  EMAIL_LEN,
  JwtInput,
} from "../email/index.js"
import { ServiceContractBase } from "./ServiceBase.js"
import { assert } from "ts-essentials"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { Account } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"

export class OidcKeyRegistryService extends ServiceContractBase {
  private emailRegistryStoreClient: EmailRegistryStoreClient

  constructor(
    wallet: ObsidionWallet,
    emailRegistryUrl: string,
    networkId: string,
    oidcKeyRegistryAddress?: AztecAddress,
  ) {
    super(DEFAULT_CONTRACTS.oidcKeyRegistry, wallet, oidcKeyRegistryAddress)
    this.emailRegistryStoreClient = new EmailRegistryStoreClient(emailRegistryUrl, networkId)
  }

  public async getOidcKeyRegistryContract(): Promise<OidcKeyRegistryContract> {
    return (await this.getContract()) as OidcKeyRegistryContract
  }

  /**
   * Check if a JWK id (Poseidon2 hash of the RSA public key modulus) is on
   * the OidcKeyRegistry allowlist. Cached zkJWT proofs should be validated
   * against this before being reused to avoid on-chain reverts from
   * PaylinkEmail.claim's registry check.
   */
  public async isValidJwk(
    jwkId: string | bigint,
    account: Account,
    issHash?: string | bigint,
  ): Promise<boolean> {
    assert(issHash !== undefined, "Issuer hash is required for OIDC JWK validation")
    const emailRegistry = await this.getOidcKeyRegistryContract()
    const issuerField = Fr.fromString(issHash.toString())
    const jwkField = Fr.fromString(jwkId.toString())
    const simResult = await emailRegistry.methods
      .is_valid_jwk(issuerField, jwkField)
      .simulate({ from: account.getAddress() })
    return simResult.result !== 0n
  }

  /**
   * Check if an `aud` hash (Poseidon2 hash of the OAuth client id field) is
   * on the OidcKeyRegistry allowlist. Counterpart of `isValidJwk` — both must
   * pass before a cached zkJWT proof may be reused.
   */
  public async isAudAllowed(audHash: string | bigint, account: Account): Promise<boolean> {
    const emailRegistry = await this.getOidcKeyRegistryContract()
    const audField = Fr.fromString(audHash.toString())
    const simResult = await emailRegistry.methods
      .is_aud_allowed(audField)
      .simulate({ from: account.getAddress() })
    return simResult.result !== 0n
  }

  public async getRegisteredAddress(email: string, account: Account): Promise<string | null> {
    try {
      const emailHash: Fr = (await this.getEmailHash(email)) as unknown as Fr
      const emailRegistry = (await this.getOidcKeyRegistryContract()) as any
      const simResult = await emailRegistry.methods
        .get_associated_address(emailHash)
        .simulate({ from: account.getAddress() })
      if (!simResult?.result) return null
      const addrStr = simResult.result.toString()
      // Zero-address sentinel: 10+ leading zeros after the 0x prefix.
      if (addrStr.startsWith("0x") && addrStr.slice(2).startsWith("0".repeat(10))) {
        return null
      }
      return addrStr
    } catch (error) {
      console.error("getRegisteredAddress failed:", error)
      return null
    }
  }

  public async checkEmailHash(email: string): Promise<boolean> {
    try {
      const preEmailHash = await this.getPreEmailHash(email)
      const subHash = await this.emailRegistryStoreClient.getSubHashFromBackend(preEmailHash)
      return subHash !== undefined
    } catch (error) {
      console.error("Failed to check email hash:", error)
      return false
    }
  }

  public async sendSubHashToBackend(preEmailHash: bigint, subHash: bigint) {
    await this.emailRegistryStoreClient.sendSubHashToBackend(preEmailHash, subHash)
  }

  private async getEmailHash(email: string) {
    const preEmailHash = await this.getPreEmailHash(email)
    const subHash = await this.emailRegistryStoreClient.getSubHashFromBackend(preEmailHash)
    assert(subHash !== null, "Sub hash not found")
    const emailHash = poseidon2Hash([BigInt(subHash), preEmailHash])
    console.log("emailHash", emailHash)
    return emailHash
  }

  public async decodeEmail(input: JwtInput): Promise<string> {
    // Decode the payload from header_and_payload using base64_decode_offset
    const raw = input.header_and_payload.storage.slice(0, input.header_and_payload.len)
    const headerAndPayload = Buffer.from(raw).toString("ascii")
    const payloadBase64Url = headerAndPayload.slice(input.base64_decode_offset)
    const jsonStr = Buffer.from(payloadBase64Url, "base64url").toString("utf8")
    const payload = JSON.parse(jsonStr)
    return payload.email as string
  }

  private async getPreEmailHash(email: string) {
    return poseidon2HashPackedString(email, EMAIL_LEN)
  }
}
