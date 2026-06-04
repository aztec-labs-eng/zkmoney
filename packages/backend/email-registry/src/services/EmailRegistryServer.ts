// Server-side admin operations for the Email Registry contract.
// Only the backend should instantiate this — handles deployment, JWK/AUD management.

import type { Account } from "@aztec/aztec.js/account"
import { BatchCall, type SendInteractionOptions } from "@aztec/aztec.js/contracts"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  EmailRegistryContract,
  ServiceContractBase,
  processAud,
} from "@obsidion/sdk"
import type { ObsidionWalletBackend } from "@obsidion/sdk/backend"

export class EmailRegistryServer extends ServiceContractBase {
  public networkId: string

  constructor(
    wallet: ObsidionWalletBackend,
    admin: Account,
    networkId: string,
    contractService?: ContractService,
  ) {
    super(DEFAULT_CONTRACTS.emailRegistry, wallet, undefined, admin, contractService)
    this.networkId = networkId
  }

  public async getEmailRegistry(): Promise<EmailRegistryContract> {
    return (await this.getContract()) as EmailRegistryContract
  }

  public async simulatePublicIsValidJwk(jwkId: bigint): Promise<boolean> {
    const emailRegistry = await this.getEmailRegistry()
    const { result } = await emailRegistry.methods
      .is_valid_jwk(jwkId)
      .simulate({ from: this.getDeployer() })
    return result
  }

  public async addJWK(jwkId: bigint, options?: SendInteractionOptions) {
    try {
      const emailRegistry = await this.getEmailRegistry()
      const sendOptions = await this.getSendOptions(this.getDeployer(), { sendOptions: options })

      await emailRegistry.withWallet(this.wallet).methods.add_jwk(jwkId).send(sendOptions)

      console.log("JWK added to contract", jwkId.toString())
    } catch (error) {
      // Rethrow: a swallowed failure here lets JWKSyncService record the key in the DB anyway
      // (the DB write follows this call), desyncing the registry from on-chain. The caller must
      // see the failure and abort the run — especially once fees are paid via the PasswordFPC.
      console.error("Error adding JWK to contract:", error)
      throw error
    }
  }

  public async removeJWK(jwkId: bigint, options?: SendInteractionOptions): Promise<void> {
    try {
      const emailRegistry = await this.getEmailRegistry()
      const sendOptions = await this.getSendOptions(this.getDeployer(), { sendOptions: options })

      await emailRegistry.withWallet(this.wallet).methods.remove_jwk(jwkId).send(sendOptions)

      console.log(`Removed JWK ID: ${jwkId.toString()}`)
    } catch (error) {
      // Rethrow so the caller aborts the run rather than desyncing the DB (see addJWK).
      console.error("Error removing JWK ID from contract:", error)
      throw error
    }
  }

  public async addAudToContract(aud: string, options?: SendInteractionOptions) {
    console.log("addAudToContract...")
    const audHash = processAud(aud)
    const emailRegistry = await this.getEmailRegistry()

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
    const emailRegistry = await this.getEmailRegistry()
    const audHash = processAud(aud)

    try {
      const sendOptions = await this.getSendOptions(this.getDeployer(), { sendOptions: options })
      await emailRegistry.methods.remove_aud(BigInt(audHash)).send(sendOptions)
      console.log("Aud removed from contract")
    } catch (error) {
      console.error("Error removing aud from contract:", error)
    }
  }

  async deployEmailRegistry(options?: SendInteractionOptions): Promise<EmailRegistryContract> {
    const sendOptions = await this.getSendOptions(this.getDeployer(), { sendOptions: options })
    const contract = (await this.deployContract(
      [this.getDeployer()],
      sendOptions,
    )) as EmailRegistryContract
    return contract
  }

  async deployEmailRegistryAndInitialize(aud: string, options?: SendInteractionOptions) {
    console.log("Deploying and initializing Email Registry contract...")
    const emailRegistry = await this.deployEmailRegistry(options)

    console.log("Adding audience to contract...")
    await this.addAudToContract(aud, options)

    return emailRegistry
  }

  public async batchAddAudsAndJWKs(
    auds: string[],
    jwkIds: bigint[],
    options?: SendInteractionOptions,
  ) {
    const emailRegistry = await this.getEmailRegistry()
    const sendOptions = await this.getSendOptions(this.getDeployer(), { sendOptions: options })

    const calls = [
      ...auds.map((aud) => emailRegistry.methods.add_aud(BigInt(processAud(aud)))),
      ...jwkIds.map((id) => emailRegistry.methods.add_jwk(id)),
    ]

    if (calls.length === 0) {
      console.log("No AUDs or JWKs to add")
      return
    }

    // Aztec account entrypoint allows max 5 function calls per tx (including fee payment).
    // So we can fit at most 4 calls per batch.
    const MAX_CALLS_PER_BATCH = 4
    console.log(`Batch adding ${auds.length} AUDs and ${jwkIds.length} JWKs...`)

    for (let i = 0; i < calls.length; i += MAX_CALLS_PER_BATCH) {
      const chunk = calls.slice(i, i + MAX_CALLS_PER_BATCH)
      console.log(`  Sending batch ${Math.floor(i / MAX_CALLS_PER_BATCH) + 1} (${chunk.length} calls)...`)
      await new BatchCall(this.wallet, chunk).send(sendOptions)
    }

    console.log("Batch add complete")
  }
}
