import { poseidon2Hash } from "@zkpassport/poseidon2"
import { EmailRegistryContract, DEFAULT_CONTRACTS } from "@obsidion/contracts"
import {
  EmailRegistryStoreClient,
  stringToFixedByteArray,
  bytesToFields,
  EMAIL_LEN,
  JwtInput,
} from "../email/index.js"
import { ServiceContractBase } from "./ServiceBase.js"
import { assert } from "ts-essentials"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { Account } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"

export class EmailRegistryService extends ServiceContractBase {
  private emailRegistryStoreClient: EmailRegistryStoreClient

  constructor(
    wallet: ObsidionWallet,
    emailRegistryUrl: string,
    networkId: string,
    emailRegistryAddress?: AztecAddress,
  ) {
    super(DEFAULT_CONTRACTS.emailRegistry, wallet, emailRegistryAddress)
    this.emailRegistryStoreClient = new EmailRegistryStoreClient(emailRegistryUrl, networkId)
  }

  public async getEmailRegistryContract(): Promise<EmailRegistryContract> {
    return (await this.getContract()) as EmailRegistryContract
  }

  /**
   * Check if a JWK id (Poseidon2 hash of the RSA public key modulus) is on
   * the EmailRegistry allowlist. Cached zkJWT proofs should be validated
   * against this before being reused to avoid on-chain reverts from
   * PaylinkEmail.claim's `assert_aud_and_jwk_id`.
   */
  public async isValidJwk(jwkId: string | bigint, account: Account): Promise<boolean> {
    const emailRegistry = await this.getEmailRegistryContract()
    const jwkField = Fr.fromString(jwkId.toString())
    try {
      const call = await emailRegistry.methods.is_valid_jwk(jwkField).getFunctionCall()
      return await this.wallet.simulatePublicCall(call, "bool")
    } catch (e) {
      console.log("simulatePublicCall failed, falling back to contract instance method: ", e)
      const simResult = await emailRegistry.methods
        .is_valid_jwk(jwkField)
        .simulate({ from: account.getAddress() })
      return simResult.result !== 0n
    }
  }

  /**
   * Check if an `aud` hash (Poseidon2 hash of the OAuth client id field) is
   * on the EmailRegistry allowlist. Counterpart of `isValidJwk` — both must
   * pass before a cached zkJWT proof may be reused.
   */
  public async isAudAllowed(audHash: string | bigint, account: Account): Promise<boolean> {
    const emailRegistry = await this.getEmailRegistryContract()
    const audField = Fr.fromString(audHash.toString())
    try {
      const call = await emailRegistry.methods.is_aud_allowed(audField).getFunctionCall()
      return await this.wallet.simulatePublicCall(call, "bool")
    } catch (e) {
      console.log("simulatePublicCall failed, falling back to contract instance method: ", e)
      const simResult = await emailRegistry.methods
        .is_aud_allowed(audField)
        .simulate({ from: account.getAddress() })
      return simResult.result !== 0n
    }
  }

  public async getRegisteredAddress(email: string, account: Account): Promise<string | null> {
    console.log("getRegisteredAddress: ", email, account.getAddress().toString())
    try {
      // Hash the email using the same method as in the contract
      const emailHash: Fr = (await this.getEmailHash(email)) as unknown as Fr
      console.log("emailHash: ", emailHash.toString())

      const emailRegistry = await this.getEmailRegistryContract()
      const call = await emailRegistry.methods.get_associated_address(emailHash).getFunctionCall()
      const preassociatedAddress = await this.wallet.simulatePublicCall(call, "address")
      console.log("preassociatedAddress: ", preassociatedAddress.toString())

      // Check if address has 10 or more leading zeros (essentially zero address)
      const addrStr = preassociatedAddress.toString()
      if (addrStr.startsWith("0x") && addrStr.slice(2).startsWith("0".repeat(10))) {
        return null
      }

      return preassociatedAddress.toString()
    } catch (error) {
      console.log("simulatePublicCalls failed, falling back to contract instance method:", error)
      // Fallback to contract instance method
      try {
        const emailRegistry = await this.getEmailRegistryContract()
        const emailHash: Fr = (await this.getEmailHash(email)) as unknown as Fr

        const preassociatedAddress = await emailRegistry.methods
          .get_associated_address(emailHash)
          .simulate({ from: account.getAddress() })

        const addrStr = preassociatedAddress.toString()
        if (addrStr.startsWith("0x") && addrStr.slice(2).startsWith("0".repeat(10))) {
          return null
        }
        return preassociatedAddress ? preassociatedAddress.toString() : null
      } catch (fallbackError) {
        console.error("Fallback also failed:", fallbackError)
        return null
      }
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
    const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
    const emailFields = bytesToFields(emailBytes)
    const preEmailHash = poseidon2Hash(emailFields)
    return preEmailHash
  }
}
