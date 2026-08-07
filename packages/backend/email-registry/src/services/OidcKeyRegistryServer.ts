// Server-side admin operations for the OidcKeyRegistry contract.
// Only the backend should instantiate this — handles deployment, JWK/AUD management.

import type { Account } from "@aztec/aztec.js/account"
import { BatchCall, type SendInteractionOptions } from "@aztec/aztec.js/contracts"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  OidcKeyRegistryContract,
  PublicKeyRegistry,
  SUPPORTED_OIDC_ISSUERS,
  ServiceContractBase,
  processAud,
  processIssuer,
} from "@obsidion/sdk"
import type { ObsidionWalletBackend } from "@obsidion/sdk/backend"

const MAX_KEYS_PER_ISSUER = 10

export class OidcKeyRegistryServer extends ServiceContractBase {
  public networkId: string

  constructor(
    wallet: ObsidionWalletBackend,
    admin: Account,
    networkId: string,
    contractService?: ContractService,
  ) {
    super(DEFAULT_CONTRACTS.oidcKeyRegistry, wallet, undefined, admin, contractService)
    this.networkId = networkId
  }

  public async getOidcKeyRegistry(): Promise<OidcKeyRegistryContract> {
    return (await this.getContract()) as OidcKeyRegistryContract
  }

  private issuerToHash(issuerOrHash: string | bigint): bigint {
    if (typeof issuerOrHash === "bigint") return issuerOrHash
    if (issuerOrHash.startsWith("0x")) return BigInt(issuerOrHash)
    return BigInt(processIssuer(issuerOrHash))
  }

  private padJwkIds(jwkIds: bigint[]): bigint[] {
    if (jwkIds.length > MAX_KEYS_PER_ISSUER) {
      throw new Error(`Too many JWKs for issuer: ${jwkIds.length} > ${MAX_KEYS_PER_ISSUER}`)
    }
    return [...jwkIds, ...Array(MAX_KEYS_PER_ISSUER - jwkIds.length).fill(0n)]
  }

  public async simulatePublicIsValidJwk(
    jwkId: bigint,
    issuerOrHash: string | bigint = GOOGLE_OIDC_ISSUER,
  ): Promise<boolean> {
    const emailRegistry = await this.getOidcKeyRegistry()
    const hIss = this.issuerToHash(issuerOrHash)
    const { result } = await emailRegistry.methods
      .is_valid_jwk(hIss, jwkId)
      .simulate({ from: this.getDeployer() })
    return result
  }

  public async setIssuerJwks(
    issuerOrHash: string | bigint,
    jwkIds: bigint[],
    options?: SendInteractionOptions,
  ) {
    try {
      const emailRegistry = await this.getOidcKeyRegistry()
      const sendOptions = await this.getSendOptions(this.getDeployer(), { sendOptions: options })
      const hIss = this.issuerToHash(issuerOrHash)
      const paddedJwkIds = this.padJwkIds(jwkIds)

      await emailRegistry.methods
        .set_issuer_jwks(hIss, paddedJwkIds, jwkIds.length)
        .send(sendOptions)

      console.log(`Issuer JWK set updated`, {
        hIss: `0x${hIss.toString(16)}`,
        count: jwkIds.length,
      })
    } catch (error) {
      // Rethrow: a swallowed failure here lets JWKSyncService record the key in the DB anyway
      // (the DB write follows this call), desyncing the registry from on-chain. The caller must
      // see the failure and abort the run — especially once fees are paid via the PasswordFPC.
      console.error("Error updating issuer JWK set:", error)
      throw error
    }
  }

  public async setGoogleJwks(jwkIds: bigint[], options?: SendInteractionOptions) {
    await this.setIssuerJwks(GOOGLE_OIDC_ISSUER, jwkIds, options)
  }

  public async setAppleJwks(jwkIds: bigint[], options?: SendInteractionOptions) {
    await this.setIssuerJwks(APPLE_OIDC_ISSUER, jwkIds, options)
  }

  public async syncProviderJwksToContract(options?: SendInteractionOptions) {
    const pkr = new PublicKeyRegistry()
    for (const issuer of SUPPORTED_OIDC_ISSUERS) {
      const keys = await pkr.getPublicKeysByIssuer(issuer)
      await this.setIssuerJwks(
        issuer,
        keys.filter((key) => key.jwk_id != null).map((key) => BigInt(key.jwk_id!)),
        options,
      )
    }
  }

  /** @deprecated OIDC JWK rotation is issuer-scoped; prefer setIssuerJwks. */
  public async addJWK(jwkId: bigint, options?: SendInteractionOptions) {
    await this.setIssuerJwks(GOOGLE_OIDC_ISSUER, [jwkId], options)
  }

  /** @deprecated OIDC JWK rotation invalidates/replaces an issuer set, not a single key. */
  public async removeJWK(_jwkId: bigint, options?: SendInteractionOptions): Promise<void> {
    await this.setIssuerJwks(GOOGLE_OIDC_ISSUER, [], options)
  }

  public async addAudToContract(aud: string, options?: SendInteractionOptions) {
    console.log("addAudToContract...")
    const audHash = processAud(aud)
    const emailRegistry = await this.getOidcKeyRegistry()

    try {
      const { result: isAudInContract } = await emailRegistry.methods
        .is_aud_allowed(BigInt(audHash))
        .simulate({ from: this.getDeployer() })
      if (isAudInContract) {
        console.log("Aud already in contract")
        return
      }

      const sendOptions = await this.getSendOptions(this.getDeployer(), { sendOptions: options })
      await emailRegistry.methods.add_aud(BigInt(audHash)).send(sendOptions)
      console.log("Aud added to contract")
    } catch (error) {
      console.error("Error adding aud to contract:", error)
    }
  }

  public async removeAudFromContract(aud: string, options?: SendInteractionOptions) {
    const emailRegistry = await this.getOidcKeyRegistry()
    const audHash = processAud(aud)

    try {
      const sendOptions = await this.getSendOptions(this.getDeployer(), { sendOptions: options })
      await emailRegistry.methods.remove_aud(BigInt(audHash)).send(sendOptions)
      console.log("Aud removed from contract")
    } catch (error) {
      console.error("Error removing aud from contract:", error)
    }
  }

  async deployOidcKeyRegistry(options?: SendInteractionOptions): Promise<OidcKeyRegistryContract> {
    const sendOptions = await this.getSendOptions(this.getDeployer(), { sendOptions: options })
    const contract = (await this.deployContract(
      [this.getDeployer(), this.getDeployer()],
      sendOptions,
    )) as OidcKeyRegistryContract
    return contract
  }

  async deployOidcKeyRegistryAndInitialize(aud: string, options?: SendInteractionOptions) {
    console.log("Deploying and initializing OidcKeyRegistry contract...")
    const emailRegistry = await this.deployOidcKeyRegistry(options)

    console.log("Adding audience to contract...")
    await this.addAudToContract(aud, options)

    return emailRegistry
  }

  public async batchAddAudsAndJWKs(
    auds: string[],
    jwkIds: bigint[],
    options?: SendInteractionOptions,
  ) {
    const issuerJwks = Object.fromEntries(SUPPORTED_OIDC_ISSUERS.map((issuer) => [issuer, jwkIds]))
    await this.batchAddAudsAndIssuerJwks(auds, issuerJwks, options)
  }

  public async batchAddAudsAndIssuerJwks(
    auds: string[],
    issuerJwks: Record<string, bigint[]>,
    options?: SendInteractionOptions,
  ) {
    const emailRegistry = await this.getOidcKeyRegistry()
    const sendOptions = await this.getSendOptions(this.getDeployer(), { sendOptions: options })
    const issuerEntries = Object.entries(issuerJwks)
    const totalJwks = issuerEntries.reduce((sum, [, ids]) => sum + ids.length, 0)

    const calls = [
      ...auds.map((aud) => emailRegistry.methods.add_aud(BigInt(processAud(aud)))),
      ...issuerEntries.map(([issuer, jwkIds]) =>
        emailRegistry.methods.set_issuer_jwks(
          this.issuerToHash(issuer),
          this.padJwkIds(jwkIds),
          jwkIds.length,
        ),
      ),
    ]

    if (auds.length === 0 && totalJwks === 0) {
      console.log("No AUDs or JWKs to add")
      return
    }

    // Aztec account entrypoint allows max 5 function calls per tx (including fee payment).
    // So we can fit at most 4 calls per batch.
    const MAX_CALLS_PER_BATCH = 4
    console.log(
      `Batch adding ${auds.length} AUDs and ${totalJwks} JWKs across ${issuerEntries.length} issuers...`,
    )

    for (let i = 0; i < calls.length; i += MAX_CALLS_PER_BATCH) {
      const chunk = calls.slice(i, i + MAX_CALLS_PER_BATCH)
      console.log(
        `  Sending batch ${Math.floor(i / MAX_CALLS_PER_BATCH) + 1} (${chunk.length} calls)...`,
      )
      await new BatchCall(this.wallet, chunk).send(sendOptions)
    }

    console.log("Batch add complete")
  }
}
